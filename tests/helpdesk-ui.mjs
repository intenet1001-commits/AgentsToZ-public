/** Real local receipt hosts and rendered components; official installers/auth/AI replaced only at their boundary. */
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MacSetupHost} from '../src/macSetupHost.ts';
import {handleMacSetup} from '../src/macSetupHttp.ts';
import {ONBOARDING_EXECUTION_HEADER} from '../src/onboardingGithub.ts';

const fixtureCapability='0'.repeat(64);
import {HelpdeskHost} from '../src/helpdeskHost.ts';
import {OnboardingCloudHost} from '../src/onboardingCloudHost.ts';
import {MobileGoogleSetup} from '../src/mobileGoogleSetup.ts';
import {handleAgentInstructionsWithMcp} from '../src/agentInstructionsConsent.ts';
import {createControlProfileConnections} from '../src/controlProfileConnections.ts';
import {HelpdeskDevicesHost} from '../src/helpdeskDevicesHost.ts';
const root=mkdtempSync(join(tmpdir(),'atz-helpdesk-screen-')),output=join(import.meta.dir,'../output/playwright/helpdesk');mkdirSync(output,{recursive:true});
const build=await Bun.build({entrypoints:['tests/fixtures/helpdesk/panel.tsx'],target:'browser',format:'esm',loader:{'.png':'dataurl'}});assert.equal(build.success,true,build.logs.join('\n'));const js=await build.outputs[0].text();
const cssFile=join(root,'app.css'),cssBuild=Bun.spawn(['./node_modules/.bin/tailwindcss','-i','src/index.css','-o',cssFile],{stdout:'ignore',stderr:'pipe'});assert.equal(await cssBuild.exited,0,await new Response(cssBuild.stderr).text());const css=readFileSync(cssFile,'utf8')+'\n'+await Promise.all(build.outputs.filter(o=>o.path.endsWith('.css')).map(o=>o.text())).then(parts=>parts.join('\n'));
// The assistance screens have their own loopback port, temporary data and output directory.
// Run both journeys within the same time budget and wait for both even when one fails.
const assistScreens=Bun.spawn(['bun',join(import.meta.dir,'helpdesk-assist-ui.mjs')],{stdout:'inherit',stderr:'inherit'});
const results=[];let browser;
try{
for(const [engineName,engine]of [['chromium',chromium],['webkit',webkit]])for(const width of [390,1120]){
 const dir=join(root,engineName+'-'+width),installed=new Set(),installs=[],answers=[],errors=[];let authenticated=false,onlyClaude=false,loginCalls=0,loseAck=false,hold=false,noAiInstalled=true;
 const helpdeskOperations=[];let sidecarStarting=true,installedProvider;
 let tailscaleChecks=0,workroomAlertReads=0;
 const serviceAccounts=[],serviceRequests=[],aiAccountRequests=[],openedUrls=[],openedBrowsers=new Map(),cloudCalls=[],serviceLogins=new Map();let cloudConfigured=false,googleClientConfigured=false,mobileStatusReads=0;
 // A disposable person's own AI config behind the real consent handler: nothing may land there before 적용.
 const aiHome=join(dir,'ai-home'),aiData=join(dir,'ai-data'),aiClaude=join(aiHome,'.claude','CLAUDE.md');mkdirSync(aiHome,{recursive:true});
 const claudeConfig=join(aiHome,'.claude.json'),mcpExecutable=join(aiHome,'.agentstoz','bin','agentstoz-use-mcp');
 const aiConnections=createControlProfileConnections({home:aiHome,appDataDir:aiData,executable:mcpExecutable,
  agents:{claude:'/fixture/claude'},run:async()=>{throw Error('fixture should not launch an AI CLI');}});
 // 여러 기기: the real devices host over a synthetic `tailscale status --json`, and a community that dedupes sends by request ID.
 const tailscale={installed:true,status:{BackendState:'NeedsLogin',Self:{HostName:'1호 MacBook Pro',OS:'macOS',Online:false,UserID:7},Peer:null}};let deviceReads=0;
 const devicesHost=new HelpdeskDevicesHost({candidates:()=>['/synthetic/tailscale'],exists:()=>tailscale.installed,run:async()=>{deviceReads++;return {exitCode:0,stdout:JSON.stringify(tailscale.status),timedOut:false};}});
 const community={inside:false},published=new Map(),sendAttempts=[];let loseSendAck=false,failNextList=false;
 const googleAuth={external_google_enabled:false,uri_allow_list:'https://existing.example/callback',rate_limit_email_sent:2};let googleWrites=0;
 const googleSetup=new MobileGoogleSetup(join(dir,'google-login'),{target:()=>({ref:'a'.repeat(20)}),account:async id=>{const a=serviceAccounts.find(a=>a.id===id&&a.provider==='supabase');if(!a)throw Error('계정 선택 필요');return {id,revision:a.revision,email:a.verifiedEmail};},read:async()=>structuredClone(googleAuth),patch:async(_ref,_account,patch)=>{googleWrites++;Object.assign(googleAuth,patch);}});
 const cloud=new OnboardingCloudHost(join(dir,'cloud'),{configured:()=>cloudConfigured,account:async id=>({id,revision:'account-1',email:'owner@example.test'}),organizations:async()=>[{id:'organization-free',name:'나의 무료 조직',plan:'free'}],projectRefs:async()=>{cloudCalls.push('inventory');return [];},discover:async()=>{cloudCalls.push('discover');return {candidates:[],unchecked:[]};},create:async()=>{cloudCalls.push('create');return 'a'.repeat(20);},find:async()=>{cloudCalls.push('find');return 'a'.repeat(20);},wait:async()=>{},schemaPresent:async()=>false,schema:async()=>{cloudCalls.push('schema');},verify:async()=>{cloudCalls.push('verify');},save:async()=>{cloudCalls.push('save');cloudConfigured=true;}});
 const setup=new MacSetupHost(dir,{probe:async id=>({id,state:installed.has(id)?'installed':'missing',message:'격리 실행 확인'}),install:async id=>{installs.push(id);installed.add(id);},launch:async()=>{}},true);
 const host=new HelpdeskHost(join(dir,'helpdesk'),{check:async provider=>noAiInstalled||(installedProvider&&installedProvider!==provider)?'missing':authenticated&&(!onlyClaude||provider==='claude')?'ready':'signed-out',loginClaude:async()=>{loginCalls++;authenticated=true;},context:()=>({platform:'darwin'}),answer:async(p,prompt,signal)=>{answers.push({p,prompt});if(hold)await new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));return '## 첫 업무 시작\n**프로젝트·폴더**를 열고 해당 워크룸에서 첫 업무를 시작하세요. <script>unexpected()</script>';}});
 const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:async req=>{
  const requestUrl=new URL(req.url),path=requestUrl.pathname;
  if(requestUrl.searchParams.has('agentstoz-rooms'))return new Response('Isolated rooms fixture');
  if(path==='/api/agent-runtime/weekly-usage'){
    const body=await req.json();assert.deepEqual(body,{operation:'workroom-alerts'});
    switch(++workroomAlertReads){
      case 1:return Response.json({enabled:false,screen:{state:'on',devices:0}});
      case 2:return Response.json({enabled:true,screen:{state:'on',devices:2}});
      default:return Response.json({error:'unsupported in fixture'},{status:404});
    }
  }
  if(path==='/tailscale-status')return Response.json(++tailscaleChecks===1?{state:'connected',onlinePeers:2}:{state:'disconnected'});
  if(path==='/api/browser-profiles')return Response.json({profiles:[]});
  if(path==='/api/onboarding/status')return Response.json({stage:'registered',runtimeMode:'packaged'});
  if(path==='/api/portal')return Response.json({supabaseUrl:'https://'+'a'.repeat(20)+'.supabase.co'});
  if(path==='/api/agent-runtime/terminals/accounts'){
   const request=await req.json();
   aiAccountRequests.push(request);
   if(request.operation!=='defaults')return Response.json({error:'Unexpected account change'},{status:409});
   return Response.json({accounts:[],defaults:{mac:null,projects:{}}});
  }
  if(path==='/api/open-browser'){const {url,browser}=await req.json();openedUrls.push(url);openedBrowsers.set(url,browser);return Response.json({success:true});}
  if(path==='/api/agent-runtime/agent-instructions'){try{return Response.json(await handleAgentInstructionsWithMcp(await req.json(),{appDataDir:aiData,homes:()=>({home:aiHome})},()=>aiConnections));}catch(e){return Response.json({error:e.message},{status:409});}}
  if(path==='/api/agent-runtime/helpdesk'){try{const r=await req.json();if(r.operation==='cloud-status')mobileStatusReads++;return Response.json(r.operation?.startsWith('google-login-')?{googleLogin:await googleSetup.handle(r)}:r.operation?.startsWith('devices-')?{devices:await devicesHost.handle(r)}:{setup:await cloud.handle(r)});}catch(e){return Response.json({error:e.message},{status:409});}}
  if(path==='/api/agent-dialogue/manage'){
   const r=await req.json();
   if(r.operation==='announcement-list'&&failNextList){failNextList=false;return Response.json({error:'목록 응답을 받지 못했습니다.'},{status:503});}
   if(r.operation==='announcement-list')return Response.json({success:true,inside:community.inside,pending:[],sent:community.inside?[...published.values()].map(p=>p.sent).reverse():[]});
   if(r.operation==='announcement-send'){
    sendAttempts.push(r.requestId);if(!community.inside)return Response.json({error:'AGENT_DIALOGUE_COMMUNITY_OUTSIDE'},{status:409});
    let p=published.get(r.requestId);if(!p){const seq=100+published.size;p={seq,text:r.text,sent:{seq,text:r.text,createdAt:new Date().toISOString(),recipients:[{participantId:'a1a1a1a1-b2b2-4c3c-8d4d-e5e5e5e5e5e5',name:'2호',confirmedAt:null},{participantId:'b2b2b2b2-c3c3-4d4d-9e5e-f6f6f6f6f6f6',name:'3호',confirmedAt:null}]}};published.set(r.requestId,p);}
    if(p.text!==r.text)return Response.json({error:'AGENT_DIALOGUE_REQUEST_CONFLICT'},{status:409});
    if(loseSendAck){loseSendAck=false;return Response.json({error:'응답을 받지 못했습니다.'},{status:503});}
    return Response.json({success:true,roomId:'6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',seq:p.seq,recipientCount:2});
   }
   return Response.json({error:'Unsupported fixture operation'},{status:409});
  }
  if(path==='/api/agent-runtime/platform-cli'){
   const r=await req.json();serviceRequests.push(r);
   if(r.operation==='setup-status')return Response.json({setup:['github','supabase','vercel','google-workspace'].map(provider=>({provider,installed:installed.has(provider),connected:serviceAccounts.filter(a=>a.provider===provider).length}))});
   if(r.operation==='list')return Response.json({accounts:serviceAccounts,deviceDefaults:{}});
   if(r.operation==='google-client-status')return Response.json({googleClient:googleClientConfigured?{ready:true,source:'existing-cli',projectId:'synthetic-project'}:{ready:false}});
   if(r.operation==='login-onboarding-start'||r.operation==='login-start'){
    const account={id:'pcli_'+crypto.randomUUID(),provider:r.provider,label:'owner@example.test',identity:'owner@example.test',verifiedEmail:'owner@example.test',state:'ready',revision:'account-1',source:'managed'};
    const loginUrls={
     github:'https://github.com/login/device',
     supabase:'https://supabase.com/dashboard/cli/login?session_id=synthetic',
     vercel:'https://vercel.com/oauth/device',
     'google-workspace':'https://accounts.google.com/o/oauth2/auth?client_id=synthetic',
    };
    assert.ok(loginUrls[r.provider]);
    const login={id:r.requestId,provider:r.provider,purpose:r.purpose,email:r.email??'',googleReadServices:r.googleReadServices,state:'waiting',expiresAt:Date.now()+600000,url:loginUrls[r.provider]};
    serviceLogins.set(login.id,{login,account});return Response.json({login});
   }
   if(r.operation==='login-status'){
    const pending=serviceLogins.get(r.loginId);if(!pending)return Response.json({error:'missing'},{status:404});
    if(pending.login.state!=='completed'){pending.login={...pending.login,email:pending.account.verifiedEmail,state:'completed',url:undefined,account:pending.account};serviceAccounts.push(pending.account);}return Response.json({login:pending.login});
   }
   return Response.json({error:'Unsupported fixture operation'},{status:409});
  }
  if(path==='/helpdesk'){const body=await req.json();helpdeskOperations.push(body.operation);if(sidecarStarting)return Response.json({error:'로컬 서버가 준비 중입니다.'},{status:503});try{await host.recoverInterrupted();const v=await host.handle(body);if(body.operation==='ask'&&loseAck){loseAck=false;return Response.json({error:'응답 확인에 실패했습니다. 같은 요청 결과를 확인하세요.'},{status:503});}return Response.json(v);}catch(e){return Response.json({error:e.message},{status:409});}}
  if(path==='/setup'){
   // Model the native proxy with only the private capability of this isolated test.
   const nativeRequest=new Request(new URL('/api/onboarding/mac-setup',req.url),{
    method:req.method,headers:{'Content-Type':'application/json',[ONBOARDING_EXECUTION_HEADER]:fixtureCapability},body:await req.text(),
   });
   return handleMacSetup(nativeRequest,fixtureCapability,()=>setup);
  }
  if(path==='/app.js')return new Response(js,{headers:{'Content-Type':'text/javascript'}});
  return new Response(`<html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><body class="bg-[var(--bg)] text-[var(--ink)]"><div id="root"></div><p id="destination"></p><script type="module" src="/app.js"></script></body></html>`,{headers:{'Content-Type':'text/html'}});
 }});
 try{
  browser=await engine.launch();const page=await browser.newPage({viewport:{width,height:950}});page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));
  await page.goto(server.url.href+'?first-run=1');
  const firstAuth=page.getByRole('region',{name:'사용할 AI 인증',exact:true});
  await page.getByRole('alert').getByText('지원 상태를 읽지 못했습니다. 기본 안내는 계속 볼 수 있습니다.').waitFor();
  assert.equal(await page.getByRole('button',{name:'같은 요청 결과 확인',exact:true}).count(),0,
    'A failed first read has no submitted AI request to recover');
  const retrySupport=page.getByRole('button',{name:'지원 상태 다시 확인',exact:true});
  await retrySupport.click();
  await page.getByRole('alert').getByText('지원 상태를 읽지 못했습니다. 기본 안내는 계속 볼 수 있습니다.').waitFor();
  sidecarStarting=false;
  await retrySupport.click();
  await firstAuth.getByRole('button',{name:'Codex 설치하기',exact:true}).waitFor();
  assert.deepEqual(helpdeskOperations,['check','check','check'],'Retry must repeat the first-run account probe');
  // A new user with only Claude installed can enter its official sign-in immediately.
  noAiInstalled=false;installedProvider='claude';
  const recheck=firstAuth.getByRole('button',{name:'인증·연결 다시 확인',exact:true});
  await recheck.click();
  await firstAuth.getByRole('button',{name:'Claude · 계정 연결 필요',pressed:true}).waitFor();
  assert.equal(await firstAuth.getByRole('button',{name:'Claude 공식 로그인 시작'}).isEnabled(),true);
  await firstAuth.screenshot({path:join(output,engineName+'-'+width+'-first-claude.png')});
  const manualCodex=firstAuth.getByRole('button',{name:'Codex · 프로그램 설치 필요',exact:true});
  await manualCodex.click();await recheck.click();
  await firstAuth.getByRole('button',{name:'Codex · 프로그램 설치 필요',pressed:true}).waitFor();

  // The provider chosen in Programs follows the person back via either navigation entry.
  for(const viaTab of [false,true]){
    await manualCodex.click();
    await page.getByRole('navigation',{name:'헬프데스크 준비 단계'}).getByRole('button',{name:'프로그램',exact:true}).click();
    const tools=page.getByRole('group',{name:'이 Mac에서 할 일',exact:true});
    if(viaTab)await tools.getByRole('checkbox',{name:'Codex로 작업',exact:true}).check();
    await tools.getByRole('checkbox',{name:'Codex로 작업',exact:true}).uncheck();
    await tools.getByRole('checkbox',{name:'Claude로 작업',exact:true}).check();
    if(viaTab)await page.getByRole('navigation',{name:'헬프데스크 준비 단계'}).getByRole('button',{name:'AI 연결',exact:true}).click();
    else await page.getByRole('button',{name:'AI 연결로 이동',exact:true}).click();
    await firstAuth.getByRole('button',{name:'Claude · 계정 연결 필요',pressed:true}).waitFor();
  }
  // Visiting Programs to inspect the tool list does not override a newer manual AI choice.
  await manualCodex.click();
  await page.getByRole('navigation',{name:'헬프데스크 준비 단계'}).getByRole('button',{name:'프로그램',exact:true}).click();
  await page.getByRole('button',{name:'AI 연결로 이동',exact:true}).click();
  await firstAuth.getByRole('button',{name:'Codex · 프로그램 설치 필요',pressed:true}).waitFor();
  assert.equal(loginCalls,0,'Preparing or choosing an AI must not start its external login');
  installedProvider=undefined;noAiInstalled=true;await recheck.click();
  await firstAuth.getByRole('button',{name:'Claude · 프로그램 설치 필요',exact:true}).click();
  await firstAuth.getByRole('button',{name:'Claude Code 설치하기',exact:true}).waitFor();
  noAiInstalled=false;
  await firstAuth.getByRole('button',{name:'인증·연결 다시 확인',exact:true}).click();
  await firstAuth.getByRole('button',{name:'Codex · 계정 연결 필요',exact:true}).waitFor();
  await firstAuth.getByRole('button',{name:'Claude · 계정 연결 필요',exact:true}).waitFor();
  assert.equal(loginCalls,0,'Opening the first installation guide starts no external sign-in');
  await firstAuth.getByRole('button',{name:'AI는 나중에 연결',exact:true}).click();
  await page.getByRole('log',{name:'헬프데스크 대화'}).waitFor();
  await page.goto(server.url.href);
  await page.getByRole('log',{name:'헬프데스크 대화'}).getByText('안녕하세요! 아젠투지를 처음 쓰시나요?',{exact:true}).waitFor();
  await page.getByLabel('헬프데스크 질문').fill('Tavily API 키는 어디에 등록하나요?');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await page.getByRole('button',{name:'Tavily 키 등록 열기',exact:true}).click();
  const tavilySetup=page.getByRole('region',{name:'Tavily 키 등록',exact:true});
  await tavilySetup.getByText(/앱 설정 → 계정 → Tavily 웹 검색/).waitFor();
  await tavilySetup.getByRole('button',{name:'질문으로 돌아가기',exact:true}).click();
  assert.equal(installs.length,0);assert.equal(loginCalls,0);assert.equal(answers.length,0);await page.screenshot({path:join(output,engineName+'-'+width+'-welcome.png')});
  const bundledAnswer=page.getByRole('log',{name:'헬프데스크 대화'});
  await page.getByLabel('헬프데스크 질문').fill('6시간 업무보고가 안 보여요');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await bundledAnswer.getByText('전체방 업무보고 확인하기',{exact:true}).waitFor();
  await bundledAnswer.getByText(/「응답 수집 중」/).waitFor();
  await bundledAnswer.getByText(/아젠투지 대화 → 자리·선임 → 정기 업무보고 시각/).waitFor();
  await bundledAnswer.getByRole('button',{name:'아젠투지 대화 열기',exact:true}).click();
  assert.equal(await page.locator('#destination').textContent(),'앱 화면: rooms');
  assert.equal(answers.length,0,'Hall report guidance and navigation need no AI login');
  await page.getByLabel('헬프데스크 질문').fill('Antigravity에서 아젠투지 MCP 도구가 안 보여요');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await bundledAnswer.getByText('Antigravity의 아젠투지 MCP 연결 확인하기',{exact:true}).waitFor();
  await bundledAnswer.getByRole('button',{name:'AI 연결 (MCP) 열기',exact:true}).click();
  assert.equal(await page.locator('#destination').textContent(),'앱 화면: ai-mcp');
  assert.equal(answers.length,0,'MCP recovery guidance is available before AI login');
  await page.getByLabel('헬프데스크 질문').fill('REMOTE_TEAMS_CONSENT_REQUIRED');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await bundledAnswer.getByText('원격 Teams 등록과 허용 프로젝트 확인하기',{exact:true}).waitFor();
  await bundledAnswer.getByText(/「현재 허용 상태 다시 읽기」/).waitFor();
  await bundledAnswer.getByText(/시작을 막는 변경이 있는지/).waitFor();
  await bundledAnswer.getByRole('button',{name:'커뮤니티 입장·승인 열기',exact:true}).click();
  assert.equal(await page.locator('#destination').textContent(),'앱 화면: dialogue');
  assert.equal(answers.length,0,'Teams registration guidance is available before AI login');
  await page.getByLabel('헬프데스크 질문').fill('첫 프로젝트에서 Git 오류가 나요. Operation not permitted');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await bundledAnswer.getByText('Mac에서 프로젝트 폴더 접근 확인하기',{exact:true}).waitFor();
  await bundledAnswer.getByText(/시스템 설정 → 개인정보 보호 및 보안 → 파일 및 폴더/).waitFor();
  await bundledAnswer.getByRole('button',{name:'프로젝트 목록 열기',exact:true}).click();
  assert.equal(await page.locator('#destination').textContent(),'앱 화면: projects');
  assert.equal(answers.length,0,'Project folder recovery is available before AI login');
  assert.equal(openedUrls.length,0,'Project folder recovery does not start another browser login');
  await page.getByLabel('헬프데스크 질문').fill('구글 이메일 하나로 버셀 수파베이스 클라우드플레어 깃허브 구글웍스페이스 가입 준비');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await bundledAnswer.getByText('서비스 계정 가입과 Google JSON 준비',{exact:true}).waitFor();
  await bundledAnswer.getByText(/Desktop app OAuth JSON은 「Google Workspace 가입·연결」/).waitFor();
  await bundledAnswer.getByText(/「모바일 연결」에 별도의 Web application OAuth JSON/).waitFor();
  assert.equal(answers.length,0);
  await page.getByLabel('헬프데스크 질문').fill('agy 로그인에서 브라우저 코드를 어디에 붙여넣나요?');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await bundledAnswer.getByText('Antigravity Google 로그인 이어가기',{exact:true}).waitFor();
  await bundledAnswer.getByText(/같은 Antigravity 터미널의 코드 입력란/).waitFor();
  await bundledAnswer.getByRole('button',{name:'Antigravity 계정 관리 열기',exact:true}).click();
  const agyAccounts=page.getByTestId('ai-login-row-agy');
  await agyAccounts.getByRole('textbox',{name:'추가할 Antigravity 계정 이름',exact:true}).waitFor();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('data-testid')==='ai-login-row-agy');
  assert.ok(aiAccountRequests.some(request=>request.agent==='agy'&&request.operation==='defaults'));
  assert.equal(aiAccountRequests.every(request=>request.operation==='defaults'),true);
  assert.equal(openedUrls.length,0,'The FAQ opens account management without starting Google OAuth');
  assert.equal(answers.length,0);
  await page.getByRole('button',{name:'질문으로 돌아가기',exact:true}).click();
  await page.getByLabel('헬프데스크 질문').fill('연결하면서 작성한 질문');
  assert.equal(await page.getByRole('button',{name:'여러 Mac·Windows 연결',exact:true}).count(),1);
  await page.getByRole('button',{name:'여러 Mac·Windows 연결',exact:true}).click();
  await page.getByRole('button',{name:'Tailscale 설치·상태 확인',exact:true}).click();
  const tailscaleGuide=page.getByRole('region',{name:'여러 기기 연결 · Tailscale',exact:true});
  await tailscaleGuide.getByText(/아젠투지 대화는 앱의 커뮤니티 연결을 사용해요/).waitFor();
  assert.equal(await tailscaleGuide.locator('input, textarea').count(),0,'Tailscale secrets belong in its official app');
  assert.equal(await tailscaleGuide.getByRole('link',{name:'Tailscale 공식 다운로드'}).getAttribute('href'),'https://tailscale.com/download');
  assert.equal(await tailscaleGuide.getByRole('link',{name:'Tailscale 기기 목록'}).getAttribute('href'),'https://console.tailscale.com/admin/machines');
  assert.equal(tailscaleChecks,0,'Opening guidance does not invoke the local checker');
  const tailscaleCheck=tailscaleGuide.getByRole('button',{name:'이 기기 연결 확인',exact:true});
  await tailscaleCheck.click();await tailscaleGuide.getByRole('status').filter({hasText:'다른 온라인 기기 2대'}).waitFor();
  await tailscaleCheck.click();await tailscaleGuide.getByRole('status').filter({hasText:'Tailscale에 연결되어 있지 않습니다'}).waitFor();
  assert.equal(tailscaleChecks,2);assert.equal(answers.length,0);assert.equal(loginCalls,0);assert.equal(installs.length,0);
  const [rooms]=await Promise.all([page.waitForEvent('popup'),tailscaleGuide.getByRole('button',{name:'아젠투지 대화 · 전체방 열기',exact:true}).click()]);
  await rooms.waitForURL('**/?agentstoz-rooms=1&room=all');await rooms.close();
  assert.equal(tailscaleChecks,2);assert.equal(answers.length,0);
  await tailscaleGuide.getByRole('button',{name:'기기 연결로 돌아가기',exact:true}).click();
  await page.getByRole('region',{name:'여러 기기 연결 안내',exact:true}).getByRole('button',{name:'질문으로 돌아가기',exact:true}).click();
  assert.equal(await page.getByLabel('헬프데스크 질문').inputValue(),'연결하면서 작성한 질문');
  await page.getByRole('button',{name:'iPad·iPhone Mac 화면 연결',exact:true}).click();
  const screenGuide=page.getByRole('region',{name:'Mac 화면 연결 안내',exact:true});
  await screenGuide.getByText('단계 1 / 5',{exact:true}).waitFor();
  assert.equal(await screenGuide.getByRole('button',{name:'이전 단계',exact:true}).isDisabled(),true);
  await screenGuide.getByRole('button',{name:'다음 단계',exact:true}).click();
  await screenGuide.getByText('단계 2 / 5',{exact:true}).waitFor();
  await screenGuide.getByRole('button',{name:'“화면 등록 QR이 아닙니다”',exact:true}).click();
  await screenGuide.getByText('단계 1 / 4',{exact:true}).waitFor();
  await screenGuide.getByRole('button',{name:'다음 단계',exact:true}).click();
  await screenGuide.getByText(/오래된 iPad·iPhone 앱이 새 Mac QR 형식을 읽지 못할 수/).waitFor();
  await page.screenshot({path:join(output,engineName+'-'+width+'-screen-qr-help.png')});
  await screenGuide.getByRole('button',{name:'LTE·외부에서 연결 준비',exact:true}).click();
  await screenGuide.getByText(/승인된 Mac이 있으면 그 등록을 그대로 사용하세요/).waitFor();
  await screenGuide.getByRole('button',{name:'다음 단계',exact:true}).click();
  await screenGuide.getByText(/무료 플랜도 결제정보 입력 단계가 있습니다/).waitFor();
  assert.equal(await screenGuide.getByRole('link',{name:'Cloudflare 공식 가입',exact:true}).getAttribute('href'),'https://dash.cloudflare.com/sign-up');
  assert.equal(await screenGuide.getByRole('link',{name:'Cloudflare 가입·Zero Trust 설정'}).getAttribute('href'),'https://developers.cloudflare.com/cloudflare-one/setup/');
  for(let n=0;n<2;n++)await screenGuide.getByRole('button',{name:'다음 단계',exact:true}).click();
  await screenGuide.getByText('단계 4 / 6',{exact:true}).waitFor();
  await screenGuide.getByText(/같은 Wi-Fi라는 사실만으로 직접 연결이라고 판단하지 않으며/).waitFor();
  await screenGuide.getByRole('button',{name:'다음 단계',exact:true}).click();
  await screenGuide.getByText('단계 5 / 6',{exact:true}).waitFor();
  await screenGuide.getByText(/Cloudflare 로그인만으로 앱 연결이 완료되지는 않습니다/).waitFor();
  await screenGuide.getByRole('button',{name:'다음 단계',exact:true}).click();
  await screenGuide.getByText('단계 6 / 6',{exact:true}).waitFor();
  assert.equal(await screenGuide.getByRole('button',{name:'다음 단계',exact:true}).count(),0);
  await screenGuide.getByText(/근거리 성공이나 터널 Healthy만으로/).waitFor();
  assert.equal(answers.length,0);assert.equal(loginCalls,0);assert.equal(installs.length,0);
  assert.equal(serviceRequests.some(r=>!['list','setup-status'].includes(r.operation)),false,'Screen guidance cannot enroll a device or invoke account setup');
  await screenGuide.getByRole('button',{name:'질문으로 돌아가기',exact:true}).click();
  assert.equal(await page.getByLabel('헬프데스크 질문').inputValue(),'연결하면서 작성한 질문','Returning from guidance preserves the question draft');
  await page.getByLabel('헬프데스크 질문').fill('');
  // 여러 기기(Tailscale): one device skips; an installed Tailscale is never offered signup; the test message keeps its request ID.
  await page.getByRole('button',{name:'여러 Mac·Windows 연결',exact:true}).click();
  const devices=page.getByRole('region',{name:'여러 기기 연결 안내',exact:true});
  await devices.getByRole('button',{name:'한 기기만 써요',exact:true}).click();await devices.getByText(/한 기기만 쓰면 이 단계는 필요 없어요/).waitFor();
  assert.equal(deviceReads,0,'A one-device person is not checked for Tailscale');
  await devices.getByRole('button',{name:'여러 기기를 써요',exact:true}).click();
  const deviceNetwork=devices.getByRole('region',{name:'1. 이 기기의 네트워크 연결',exact:true});await deviceNetwork.getByText(/다른 기기에서 쓰는 것과 같은 계정으로 로그인하세요/).waitFor();
  assert.equal(await devices.getByRole('button',{name:'처음 가입해요',exact:true}).count(),0,'An installed Tailscale is not offered signup');assert.equal(await devices.getByRole('link',{name:'Tailscale 공식 가입 화면 열기'}).count(),0);
  tailscale.installed=false;await deviceNetwork.getByRole('button',{name:'연결 다시 확인',exact:true}).click();await deviceNetwork.getByText(/이 기기에서 Tailscale을 찾지 못했습니다/).waitFor();
  await deviceNetwork.getByRole('button',{name:'이미 쓰는 네트워크가 있어요',exact:true}).click();await deviceNetwork.getByText(/다른 기기에서 쓰는 계정으로 로그인만 하세요/).waitFor();assert.equal(await devices.getByRole('link',{name:'Tailscale 공식 가입 화면 열기'}).count(),0);
  await deviceNetwork.getByRole('button',{name:'처음 가입해요',exact:true}).click();
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/open-browser'),deviceNetwork.getByRole('link',{name:'Tailscale 공식 가입 화면 열기',exact:true}).click()]);assert.deepEqual(openedUrls,['https://login.tailscale.com/start']);openedUrls.length=0;
  tailscale.installed=true;tailscale.status={BackendState:'Running',CurrentTailnet:{Name:'owner@example.com'},Self:{HostName:'1호 MacBook Pro',OS:'macOS',Online:true,UserID:7,TailscaleIPs:['100.64.0.10']},Peer:{a:{HostName:'cs windows',OS:'windows',Online:true,UserID:7,TailscaleIPs:['100.64.0.11']},b:{HostName:'colleague-pc',OS:'windows',Online:true,UserID:9}}};
  await deviceNetwork.getByRole('button',{name:'연결 다시 확인',exact:true}).click();await deviceNetwork.getByText('완료 · 이 기기 연결됨 · 네트워크 o***@example.com',{exact:true}).waitFor();
  const devicePeer=devices.getByRole('region',{name:'2. 상대 기기 연결',exact:true});await devicePeer.getByText('완료 · 상대 기기 연결됨 · cs windows(Windows)',{exact:true}).waitFor();
  assert.equal((await page.content()).includes('100.64.'),false,'No Tailscale address reaches the screen');assert.equal((await page.content()).includes('owner@example.com'),false);
  const deviceTest=devices.getByRole('region',{name:'3. 아젠투지 시험 메시지',exact:true});await deviceTest.getByText(/이 기기가 커뮤니티에 입장해야/).waitFor();
  await deviceTest.getByRole('button',{name:'커뮤니티 입장·승인 열기',exact:true}).click();await page.getByText('앱 화면: dialogue',{exact:true}).waitFor();assert.equal(sendAttempts.length,0);
  community.inside=true;await deviceNetwork.getByRole('button',{name:'연결 다시 확인',exact:true}).click();
  loseSendAck=true;await deviceTest.getByRole('button',{name:'상대 기기에 시험 공지 보내기',exact:true}).click();await deviceTest.getByRole('alert').getByText(/시험 공지 결과를 확인하지 못했습니다/).waitFor();
  assert.equal(sendAttempts.length,1);assert.equal(published.size,1);
  await page.reload();await page.getByRole('button',{name:'여러 Mac·Windows 연결',exact:true}).click();
  await deviceTest.getByRole('button',{name:'같은 요청으로 결과 확인',exact:true}).click();await deviceTest.getByText(/상대 기기\(2호, 3호\)에서 「확인」을 누르면/).waitFor();
  assert.equal(sendAttempts.length,2);assert.equal(sendAttempts[1],sendAttempts[0],'A reopened helpdesk resends under the same request ID');assert.equal(published.size,1,'The lost answer does not create a second announcement');
  [...published.values()][0].sent.recipients[1].confirmedAt=new Date().toISOString();await deviceTest.getByRole('button',{name:'수신 확인 다시 보기',exact:true}).click();
  await deviceTest.getByText('완료 · 아젠투지 시험 공지 수신 확인 · 3호',{exact:true}).waitFor();await deviceTest.getByText('아직 확인하지 않은 기기: 2호',{exact:true}).waitFor();
  // A stored send whose list re-read fails is not an unknown send: no same-ID retry is offered, and a re-read shows it.
  failNextList=true;await deviceTest.getByRole('button',{name:'새 시험 공지 보내기',exact:true}).click();await deviceTest.getByRole('alert').getByText(/커뮤니티 공지 상태를 읽지 못했습니다/).waitFor();
  assert.equal(published.size,2);assert.equal(await deviceTest.getByText(/시험 공지 결과를 확인하지 못했습니다/).count(),0);assert.equal(await deviceTest.getByRole('button',{name:'같은 요청으로 결과 확인',exact:true}).count(),0);
  await deviceTest.getByRole('button',{name:'수신 확인 다시 보기',exact:true}).click();await deviceTest.getByText(/상대 기기\(2호, 3호\)에서 「확인」을 누르면/).waitFor();assert.equal(sendAttempts.length,3);await deviceTest.getByText(/커뮤니티 공지 상태를 읽지 못했습니다/).waitFor({state:'detached'});
  assert.equal(answers.length,0);assert.equal(installs.length,0);assert.equal(serviceRequests.some(r=>!['list','setup-status'].includes(r.operation)),false,'Multi-device help changes no account');
  await page.screenshot({path:join(output,engineName+'-'+width+'-devices.png'),fullPage:true});
  await devices.getByRole('button',{name:'질문으로 돌아가기',exact:true}).click();
  await page.getByRole('button',{name:'Google Workspace 가입·연결',exact:true}).click();
  const googleStart=page.getByRole('region',{name:'Google Workspace 연결 준비',exact:true});
  const workspaceProject=googleStart.getByLabel('프로젝트',{exact:true});
  assert.equal(await workspaceProject.locator('option[value="project-one"]').textContent(),'Workspace QA');
  await googleStart.getByLabel('읽기를 확인할 Google 서비스',{exact:true}).selectOption('Gmail');
  assert.equal(await googleStart.getByRole('button',{name:'프로젝트 Gmail 읽기 확인',exact:true}).isDisabled(),true,'Choosing a service cannot read before the user binds a project account');
  const businessSignup=googleStart.getByRole('link',{name:'회사 Google Workspace 가입',exact:true});
  const businessSignupUrl='https://workspace.google.com/business/signup/welcome?hl=ko';
  assert.equal(await businessSignup.getAttribute('href'),businessSignupUrl);
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/open-browser'),businessSignup.click()]);
  assert.deepEqual(openedUrls.splice(0),[businessSignupUrl],'Company signup is accessible without opening the personal-account panel');
  await googleStart.getByText('Google 계정이 없어요',{exact:true}).click();
  const personalSignup=googleStart.getByRole('link',{name:'개인 Google 계정 만들기',exact:true});
  assert.equal(await personalSignup.getAttribute('href'),'https://accounts.google.com/signup');
  const newGoogleClient=googleStart.getByRole('region',{name:'Google 클라이언트 준비',exact:true});
  await newGoogleClient.getByText('Google Cloud가 상업 목적 확인을 요구해요',{exact:true}).click();
  const existingProject=newGoogleClient.getByRole('link',{name:'기존 Google Cloud 프로젝트 열기',exact:true});
  const projectPickerUrl='https://console.cloud.google.com/projectselector2/home/dashboard';
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/open-browser'),existingProject.click()]);
  assert.deepEqual(openedUrls.splice(0),[projectPickerUrl]);
  assert.equal(openedBrowsers.get(projectPickerUrl),'system','The existing-project route opens in the system browser with the user’s Google session');
  await newGoogleClient.getByRole('button',{name:'이미 JSON이 있어요 · 첨부 위치로 이동',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Google Console 클라이언트 JSON');
  googleClientConfigured=true;
  assert.equal(installs.length,0);
  assert.equal(serviceRequests.some(r=>r.operation.startsWith('login-')),false,'Opening signup options must not start account login');
  await googleStart.getByRole('button',{name:'질문으로 돌아가기',exact:true}).click();
  const statusReadsBeforeMobile=mobileStatusReads;
  await page.getByRole('button',{name:'iPhone 로그인·연결 도와주세요',exact:true}).click();
  const mobile=page.getByRole('region',{name:'모바일 로그인·연결 준비',exact:true});
  const qr=mobile.getByRole('button',{name:'iPhone 연결 QR 열기',exact:true});
  const dataLogin=mobile.getByText('iPhone에서 프로젝트·기록 로그인 설정',{exact:true});
  await mobile.getByRole('heading',{name:'아젠투지 모바일 설정',exact:true}).waitFor();
  await mobile.getByText(/TestFlight.*초대 링크/).waitFor();
  await mobile.getByText(/작업 기기 연결 · QR 스캔.*6자리/).waitFor();
  await mobile.getByText(/연결한 Mac이 보이면 그 Mac과 작업 세션을 선택하세요/).waitFor();
  assert.equal(await qr.evaluate(button=>{
   const bounds=button.getBoundingClientRect(),pane=button.closest('.helpdesk-task').getBoundingClientRect();
   return bounds.top>=pane.top&&bounds.bottom<=pane.bottom;
  }),true,'The phone pairing entry fits before any scrolling');
  assert.equal(await mobile.getByRole('group',{name:'모바일 로그인 방식',exact:true}).isVisible(),false);
  const recovery=mobile.getByText('QR 발급과 기존 연결 확인',{exact:true});
  await recovery.click();
  await mobile.getByText(/서로 다른 네트워크에서도 외부 인터넷 QR/).waitFor();
  await mobile.getByText(/저장된 워크룸 연결 다시 확인/).waitFor();
  await recovery.click();
  const sessionCheck=mobile.getByText('Face ID 재인증과 알림 확인',{exact:true});
  assert.equal(workroomAlertReads,0,'The closed notification guide reads no device status.');
  await sessionCheck.click();
  const statusCheck=mobile.getByRole('button',{name:'Mac 알림 상태 다시 확인',exact:true});
  await mobile.getByRole('status').filter({hasText:'이 Mac의 워크룸 알림 꺼짐'}).waitFor();
  await mobile.getByRole('status').filter({hasText:'Screen 등록 기기 0대'}).waitFor();
  await statusCheck.click();
  await mobile.getByRole('status').filter({hasText:'이 Mac의 워크룸 알림 켜짐 Screen 등록 기기 2대'}).waitFor();
  await statusCheck.click();
  await mobile.getByRole('status').filter({hasText:'이 Mac의 워크룸 알림 상태를 확인하지 못했습니다'}).waitFor();
  await mobile.getByText(/공개 iPhone 앱.*내 커뮤니티 등록.*생체 인증으로 커뮤니티 사용 시작.*워크룸 알림 받기 · Face ID/).waitFor();
  await mobile.getByText(/기존 QR 직접 등록.*Mac → Mac 화면 → 워크룸 알림 설정.*알림 다시 켜기/).waitFor();
  await mobile.getByText(/푸시 중계가 없다고 나오면/).waitFor();
  await mobile.getByText(/생체 인증으로 이어 열기.*같은 세션/).waitFor();
  await mobile.getByText(/알림을 눌러.*세션이 열리는지/).waitFor();
  await sessionCheck.click();
  await page.screenshot({path:join(output,engineName+'-'+width+'-mobile-workroom.png')});
  await qr.click();await page.getByText('앱 화면: phone',{exact:true}).waitFor();
  assert.equal(mobileStatusReads,statusReadsBeforeMobile,'Opening the Workroom pairing entry needs no cloud status check');
  await dataLogin.click();
  await mobile.getByText('앱 데이터 저장소: 설정 필요',{exact:true}).waitFor();
  assert.ok(mobileStatusReads>statusReadsBeforeMobile);
  assert.equal(serviceRequests.some(r=>!['list','setup-status','google-client-status'].includes(r.operation)),false,'Opening Google and mobile help reads status without login, account changes or AI');
  await mobile.getByRole('button',{name:'Google Workspace CLI 연결 돕기',exact:true}).click();
  const guideEntry=page.getByRole('region',{name:'Google 클라이언트 준비',exact:true});assert.equal(await guideEntry.getByRole('button',{name:'Google 콘솔 · 클릭하며 따라하기',exact:true}).count(),0);await guideEntry.getByRole('button',{name:'클라이언트 설정 관리',exact:true}).click();await guideEntry.getByRole('button',{name:'Google 콘솔 · 클릭하며 따라하기',exact:true}).click();
  const clickGuide=page.getByRole('dialog',{name:'Google 설정 따라하기'});await clickGuide.getByRole('button',{name:'2. 자주 쓰는 API 준비하기',exact:true}).click();assert.equal(await clickGuide.getByRole('link',{name:/API 열기$/}).count(),10);assert.equal(await clickGuide.getByRole('button',{name:'동의하고 Codex 컴퓨터 사용 안내 복사',exact:true}).isDisabled(),true);assert.equal(answers.length,0);assert.equal(installs.length,0);
  await clickGuide.getByRole('button',{name:'5. 앱으로 돌아와 연결 확인',exact:true}).click();
  await clickGuide.getByRole('button',{name:'앱으로 돌아가 JSON 첨부',exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Google Console 클라이언트 JSON');
  const independentGws=page.getByRole('region',{name:'Google Workspace 연결 준비',exact:true});
  await independentGws.getByRole('heading',{name:'Google Workspace 연결',exact:true}).waitFor();
  assert.equal(await independentGws.getByRole('button',{name:'서비스 계정으로 돌아가기',exact:true}).count(),0);
  assert.deepEqual(cloudCalls,[]);
  assert.equal(installs.length,0);
  assert.equal(await independentGws.getByLabel('연결할 이메일',{exact:true}).count(),0);
  assert.equal(await independentGws.getByRole('button',{name:'공식 화면에서 로그인·인증',exact:true}).isDisabled(),true);
  await independentGws.getByRole('button',{name:'Google 프로그램 준비 · 이어하기',exact:true}).click();
  await independentGws.getByText('프로그램 실행을 확인했습니다.',{exact:true}).waitFor();
  assert.deepEqual(installs,['node','google-workspace']);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='공식 화면에서 로그인·인증'&&!b.disabled));
  assert.equal(await independentGws.getByLabel('연결할 이메일',{exact:true}).count(),0);
  await independentGws.getByRole('button',{name:'모바일 준비로 돌아가기',exact:true}).click();
  await mobile.getByRole('button',{name:'Google로 로그인 · 선택',exact:true}).click();await mobile.getByText('Google 설정을 직접 할 때 · 자세히 보기',{exact:true}).click();await mobile.getByRole('region',{name:'Google로 로그인 · 선택',exact:true}).getByText(/Web application 유형/).waitFor();
  await mobile.getByText(/agentstoz-mobile:\/\/auth\/callback\?state=\*/).waitFor();
  await mobile.getByText(/Google Provider·메일 발송·이 iPhone 로그인은 아직 확인/).waitFor();await mobile.getByRole('button',{name:'iPhone 연결 QR 열기',exact:true}).click();await page.getByText('앱 화면: phone',{exact:true}).waitFor();
  await page.getByRole('button',{name:'도움받기',exact:true}).click();
  await page.getByLabel('헬프데스크 질문').fill('아젠투지모바일 설정 안내가 필요해요');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await page.getByRole('log').getByRole('button',{name:'아젠투지 모바일 설정 열기',exact:true}).click();
  await mobile.getByRole('heading',{name:'아젠투지 모바일 설정',exact:true}).waitFor();
  assert.equal(answers.length,0,'Mobile setup guidance works before signing in to an AI');
  await page.getByRole('button',{name:'도움받기',exact:true}).click();
  await page.getByRole('button',{name:'처음 설치해요',exact:true}).click();
  await page.getByRole('button',{name:'로컬 프로젝트부터 시작',exact:true}).click();await page.getByText('앱 화면: 기존 폴더 등록',{exact:true}).waitFor();
  assert.deepEqual(installs,['node','google-workspace']);assert.equal(serviceRequests.some(r=>!['list','setup-status','google-client-status'].includes(r.operation)),false);assert.equal(answers.length,0,'A local project entry must not start installation, account login or AI');
  const start=page.getByRole('button',{name:'선택한 프로그램 준비',exact:true});
  const setupDone=page.getByText('프로그램 실행을 확인했습니다.',{exact:true});
  await start.waitFor();
  const planned=page.getByRole('list',{name:'프로그램 준비 진행상황'});
  await planned.getByRole('listitem').filter({hasText:'Codex CLI · 설치 필요'}).waitFor();
  await planned.getByRole('listitem').filter({hasText:'Node.js · npm · 실행 확인됨'}).waitFor();
  await page.screenshot({path:join(output,engineName+'-'+width+'-prepare.png')});
  assert.deepEqual(installs,['node','google-workspace']);
  assert.equal(await page.getByRole('checkbox',{name:'GitHub에 소스 보관'}).isChecked(),false);
  assert.equal(await page.getByRole('checkbox',{name:'Supabase로 동기화'}).isChecked(),false);
  await start.click();
  await setupDone.waitFor();
  assert.deepEqual(installs,['node','google-workspace','codex'],'AI alone asks for no unrelated services or second AI');
  await page.reload();
  await page.getByRole('button',{name:'처음 설치해요',exact:true}).click();
  await start.click();
  await setupDone.waitFor();
  assert.equal(installs.length,3,'Reopening reuses installed tools');

  const serviceEntry=page.getByRole('button',{name:'서비스 계정 연결하기',exact:true});
  const services=page.getByRole('region',{name:'서비스 계정 연결',exact:true});
  const next=services.getByRole('button',{name:'AI 연결로 이동',exact:true});
  await serviceEntry.click();
  await next.click();
  await page.getByRole('region',{name:'사용할 AI 인증'}).waitFor();
  assert.equal(serviceAccounts.length,0);
  assert.deepEqual(cloudCalls,[]);
  assert.equal(loginCalls,0);
  await page.getByRole('navigation',{name:'헬프데스크 준비 단계'}).getByRole('button',{name:'서비스 계정',exact:true}).click();

  await page.getByRole('button',{name:'Cloudflare 외부망 연결',exact:true}).click();
  await page.getByRole('heading',{name:'Cloudflare 사설망 연결 준비',exact:true}).waitFor();
  await page.getByRole('button',{name:'Cloudflare 공식 화면 함께 열기',exact:true}).waitFor();
  await page.getByRole('button',{name:'서비스 계정으로 돌아가기',exact:true}).click();
  await page.getByRole('button',{name:'Google Workspace',exact:true}).click();
  await page.getByRole('region',{name:'Google Workspace 연결 준비',exact:true}).getByRole('button',{name:'서비스 계정으로 돌아가기',exact:true}).click();
  assert.equal(serviceAccounts.length,0);
  assert.deepEqual(cloudCalls,[]);

  await page.getByRole('button',{name:'Vercel 웹앱 Google 로그인 · 선택',exact:true}).click();
  const wizard=page.getByRole('dialog',{name:'초기 설정'});
  const deployment=wizard.getByRole('link',{name:'Vercel에 내 개인 포털 프로젝트 만들기',exact:true});
  const nextPortalStep=wizard.getByRole('button',{name:'다음',exact:true});
  await wizard.getByText('개인 웹 포털 만들기',{exact:true}).waitFor();
  await wizard.getByTestId('setup-vercel-deploy-boundary').getByText('만들지 않는 것',{exact:true}).waitFor();
  assert.equal(await deployment.count(),0,'The first step explains what the optional portal creates before offering deployment');
  await nextPortalStep.click();
  await wizard.getByRole('heading',{name:'Supabase 데이터 준비',exact:true}).waitFor();
  assert.equal(await deployment.count(),0);
  await nextPortalStep.click();
  await wizard.getByRole('heading',{name:'Google OAuth 준비',exact:true}).waitFor();
  assert.equal(await deployment.count(),0);
  await nextPortalStep.click();
  await wizard.getByRole('heading',{name:'Vercel 프로젝트·배포',exact:true}).waitFor();
  assert.equal(new URL(await deployment.getAttribute('href')).origin,'https://vercel.com');
  await wizard.getByRole('list',{name:'단계',exact:true}).getByRole('button',{name:/개인 포털인지 확인/}).click();
  await wizard.getByRole('button',{name:'배포된 Vercel 주소 연결하기',exact:true}).click();
  await wizard.getByRole('heading',{name:'웹 주소 연결·로그인 확인',exact:true}).waitFor();
  assert.equal(await wizard.getByRole('list',{name:'단계',exact:true}).count(),0,
    'An existing portal skips creation without marking those steps complete');
  assert.equal(await wizard.getByRole('progressbar').count(),0);
  assert.equal(await wizard.getByRole('button',{name:'완료 및 동기화',exact:true}).count(),0);
  assert.equal(await wizard.getByRole('button',{name:'완료',exact:true}).count(),0);
  await wizard.getByRole('button',{name:'← 뒤로',exact:true}).click();
  await wizard.getByRole('list',{name:'단계',exact:true}).getByRole('button',{name:/Google OAuth 준비/}).waitFor();
  await wizard.getByRole('button',{name:'배포된 Vercel 주소 연결하기',exact:true}).click();
  const portalAddress=wizard.getByLabel('사용할 포털의 배포 주소');
  await portalAddress.fill('https://portal-qa.vercel.app/project');
  await wizard.getByRole('alert').waitFor();
  assert.equal(await wizard.getByRole('link',{name:'이 포털에서 로그인 확인'}).count(),0);
  await portalAddress.fill('portal-qa.vercel.app');
  const portalLogin = wizard.getByRole('link',{name:'이 포털에서 로그인 확인'});
  assert.equal(await portalLogin.getAttribute('href'),'https://portal-qa.vercel.app/');
  await portalAddress.fill('https://portal-qa.vercel.app/remote/#pairing');
  await wizard.getByRole('alert').waitFor();
  assert.equal(await portalLogin.count(),0);
  await portalAddress.fill('https://portal-qa.vercel.app/remote/');
  const googleCallback='https://'+'a'.repeat(20)+'.supabase.co/auth/v1/callback';
  await wizard.getByText(googleCallback,{exact:true}).waitFor();
  assert.equal(await portalLogin.getAttribute('href'),'https://portal-qa.vercel.app/');
  assert.equal(await wizard.getByRole('link',{name:'이 Supabase의 URL 설정 열기'}).getAttribute('href'),'https://supabase.com/dashboard/project/'+'a'.repeat(20)+'/auth/url-configuration');
  const guideLinks = [
    ['이 Supabase의 URL 설정 열기', 'https://supabase.com/dashboard/project/' + 'a'.repeat(20) + '/auth/url-configuration'],
    ['Google 웹 클라이언트 열기', 'https://console.cloud.google.com/auth/clients'],
    ['이 Supabase의 Google 공급자 열기', 'https://supabase.com/dashboard/project/' + 'a'.repeat(20) + '/auth/providers'],
    ['이 포털에서 로그인 확인', 'https://portal-qa.vercel.app/'],
  ];
  openedUrls.length = 0;
  for(const [label, url] of guideLinks){
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/open-browser'),
      wizard.getByRole('link',{name:label,exact:true}).click(),
    ]);
    assert.equal(openedUrls.at(-1), url);
    assert.equal(openedBrowsers.get(url), 'system');
  }
  openedUrls.length = 0;
  assert.deepEqual(cloudCalls,[],'Opening optional web setup does not create or change a Supabase project');
  await wizard.getByRole('button',{name:'안내 닫기',exact:true}).click();
  await page.getByRole('button',{name:'서비스 계정',exact:true}).click();
  const vercel=services.getByRole('button',{name:/^Vercel 웹사이트/});
  await vercel.click();
  await services.getByRole('button',{name:'이 서비스의 프로그램 준비',exact:true}).click();
  assert.equal(await page.getByRole('checkbox',{name:'Vercel로 웹 배포'}).isChecked(),true);
  await start.click();await setupDone.waitFor();
  assert.equal(installs.filter(id=>id==='vercel').length,1);
  await page.getByRole('checkbox',{name:'Git으로 버전 관리'}).check();
  await page.getByRole('checkbox',{name:'GitHub에 소스 보관'}).check();
  await page.getByRole('checkbox',{name:'Supabase로 동기화'}).check();
  await start.click();await setupDone.waitFor();
  assert.deepEqual([...installs.slice(4)].sort(),['git','github','supabase']);
  assert.equal(await page.getByRole('list',{name:'프로그램 준비 진행상황'}).getByText('Supabase CLI',{exact:true}).count(),1);

  await serviceEntry.click();
  assert.equal(await vercel.getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>localStorage.setItem('agentstoz-default-browser','ego-lite'));
  await services.getByRole('button',{name:/^GitHub 프로젝트/}).click();
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/open-browser'),services.getByRole('link',{name:'GitHub 회원가입',exact:true}).click()]);
  assert.deepEqual(openedUrls,['https://github.com/signup']);assert.equal(serviceAccounts.length,0);assert.equal(await services.getByLabel('연결할 이메일',{exact:true}).count(),0);
  await services.getByRole('button',{name:'공식 화면에서 로그인·인증',exact:true}).click();await services.getByText(/이메일 인증 완료/).waitFor();await services.getByRole('button',{name:'가입·설치·인증 다시 확인',exact:true}).click();
  assert.equal(await services.getByRole('region',{name:'아젠투지 클라우드 자동 준비'}).count(),0);
  await services.getByRole('button',{name:/^Supabase 아젠투지/}).click();
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/open-browser'),services.getByRole('link',{name:'Supabase 회원가입',exact:true}).click()]);
  assert.equal(openedUrls.at(-1),'https://supabase.com/dashboard/sign-up');
  assert.equal(serviceAccounts.some(account=>account.provider==='supabase'),false);
  await services.getByRole('button',{name:'공식 화면에서 로그인·인증',exact:true}).click();
  await services.getByText(/이메일 인증 완료/).waitFor();
  await services.getByRole('button',{name:'가입·설치·인증 다시 확인',exact:true}).click();
  const cloudPanel=services.getByRole('region',{name:'아젠투지 클라우드 자동 준비',exact:true});const create=cloudPanel.getByRole('button',{name:'무료 저장소 만들기',exact:true});await create.waitFor();await cloudPanel.getByText('이 계정에는 아직 아젠투지 저장소가 없어요.',{exact:true}).waitFor();assert.equal(await cloudPanel.getByText(/서울 지역/).count(),1);assert.equal(await cloudPanel.getByText(/일본/).count(),0);await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='무료 저장소 만들기')?.disabled);assert.equal(await next.isDisabled(),false);await page.screenshot({path:join(output,engineName+'-'+width+'-cloud-plan.png'),fullPage:true});await create.click();await cloudPanel.getByText('전용 저장소와 이 Mac의 연결을 확인했습니다.',{exact:true}).waitFor();assert.deepEqual(cloudCalls,['discover','inventory','create','schema','verify','save'],'An account with no AgentsToZ storage is searched (read-only) before anything is created');
  await vercel.click();
  await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/open-browser'),services.getByRole('link',{name:'Vercel 회원가입',exact:true}).click()]);
  assert.equal(openedUrls.at(-1),'https://vercel.com/signup');
  assert.equal(serviceAccounts.some(account=>account.provider==='vercel'),false);
  await services.getByRole('button',{name:'공식 화면에서 로그인·인증',exact:true}).click();
  await services.getByText(/이메일 인증 완료/).waitFor();
  assert.deepEqual(serviceRequests.filter(r=>r.operation==='login-onboarding-start').map(r=>[r.provider,r.purpose]),
   [['github','project-cli'],['supabase','app-sync-account'],['vercel','project-cli']]);
  assert.equal(serviceAccounts.find(a=>a.provider==='vercel')?.verifiedEmail,'owner@example.test');
  assert.equal(openedUrls.filter(u=>u==='https://github.com/login/device').length,1);
  assert.equal(openedUrls.filter(u=>u.startsWith('https://supabase.com/dashboard/cli/login')).length,1);
  assert.equal(openedUrls.filter(u=>u==='https://vercel.com/oauth/device').length,1);
  assert.equal(openedUrls.length,6);
  for(const url of openedUrls)assert.equal(openedBrowsers.get(url),'system',url);
  await next.click();
  await page.getByRole('region',{name:'사용할 AI 인증'}).waitFor();
  await page.getByRole('button',{name:'모바일 연결',exact:true}).click();
  await dataLogin.click();
  await mobile.getByText('앱 데이터 저장소: 연결 설정 있음 · 모바일 로그인은 별도 확인',{exact:true}).waitFor();await mobile.getByText('Supabase CLI: 계정 인증 확인 · 1개',{exact:true}).waitFor();
  installed.add('google-workspace');await mobile.getByRole('button',{name:'Google Workspace CLI 연결 돕기',exact:true}).click();
  const gws=page.getByRole('region',{name:'Google Workspace 연결 준비',exact:true});
  assert.equal(await gws.getByLabel('연결할 이메일',{exact:true}).count(),0);
  await gws.getByText('Gmail·Forms 등 추가 읽기 권한 (선택)',{exact:true}).click();
  const gmailRead=gws.getByRole('checkbox',{name:/^Gmail/}),formsRead=gws.getByRole('checkbox',{name:/^Forms/});
  assert.equal(await gmailRead.isChecked(),false);
  assert.equal(await formsRead.isChecked(),false);
  await gmailRead.check();await formsRead.check();
  assert.equal(serviceRequests.some(r=>r.operation.startsWith('login-')&&r.provider==='google-workspace'),false);
  await gws.getByRole('button',{name:'공식 화면에서 로그인·인증',exact:true}).click();
  await gws.getByText(/owner@example.test · 이메일 인증 완료/).waitFor();
  const googleRequests=serviceRequests.filter(r=>r.operation.startsWith('login-')&&r.provider==='google-workspace');
  assert.equal(googleRequests.length,1);
  assert.equal(googleRequests[0].operation,'login-onboarding-start');
  assert.deepEqual(googleRequests[0].googleReadServices,['gmail','forms']);
  assert.equal(Object.hasOwn(googleRequests[0],'email'),false);
  assert.equal(openedUrls.filter(url=>new URL(url).origin==='https://accounts.google.com').length,1);
  await gws.getByRole('button',{name:'모바일 준비로 돌아가기',exact:true}).click();await mobile.getByText('Google Workspace CLI · 선택: 계정 인증 확인 · 1개',{exact:true}).waitFor();assert.equal(answers.length,0);await page.screenshot({path:join(output,engineName+'-'+width+'-mobile-help.png'),fullPage:true});
  await mobile.getByRole('button',{name:'Google로 로그인 · 선택',exact:true}).click();
  const googlePanel=mobile.getByRole('region',{name:'모바일 Google 로그인 설정',exact:true});await googlePanel.getByRole('status').filter({hasText:'Google 설정 준비 필요'}).waitFor();
  assert.equal(googleWrites,0);await googlePanel.getByRole('button',{name:'이 프로젝트의 변경 내용 검토',exact:true}).click();await googlePanel.getByRole('alert').getByText('Google 웹 애플리케이션 JSON을 직접 첨부하세요.',{exact:true}).waitFor();
  const webClient=JSON.stringify({web:{project_id:'synthetic-project',client_id:'fixture.apps.googleusercontent.com',client_secret:'GOCSPX_SYNTHETIC_TEST_ONLY',auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token',redirect_uris:['https://'+'a'.repeat(20)+'.supabase.co/auth/v1/callback']}});
  await googlePanel.getByLabel('웹 애플리케이션 JSON · 필요할 때만 직접 첨부').setInputFiles({name:'web-client.json',mimeType:'application/json',buffer:Buffer.from(webClient)});await googlePanel.getByText('web-client.json · 검토할 준비가 됐습니다',{exact:true}).waitFor();await googlePanel.getByRole('button',{name:'이 프로젝트의 변경 내용 검토',exact:true}).click();
  const googleReview=googlePanel.getByRole('region',{name:'Google 로그인 변경 검토'}),applyGoogle=googleReview.getByRole('button',{name:'검토한 Google 로그인 설정 적용',exact:true});await applyGoogle.waitFor();assert.equal(await applyGoogle.isDisabled(),true);assert.equal(googleWrites,0);assert.equal((await page.content()).includes('GOCSPX_SYNTHETIC_TEST_ONLY'),false);
  await googleReview.getByRole('checkbox').check();await applyGoogle.click();await googlePanel.getByRole('status').filter({hasText:'Supabase 설정을 다시 읽어 등록을 확인했습니다.'}).waitFor();assert.equal(googleWrites,1);assert.equal(googleAuth.uri_allow_list,'https://existing.example/callback,agentstoz-mobile://auth/callback?state=*');assert.equal(answers.length,0);
  await googlePanel.getByRole('button',{name:'이 프로젝트의 변경 내용 검토',exact:true}).click();await googlePanel.getByText('필요한 설정이 이미 등록되어 있습니다. iPhone에서 실제 로그인을 확인하세요.',{exact:true}).waitFor();assert.equal(await googlePanel.getByRole('button',{name:'검토한 Google 로그인 설정 적용',exact:true}).count(),0);assert.equal(googleWrites,1);
  await page.screenshot({path:join(output,engineName+'-'+width+'-google-reviewed.png'),fullPage:true});
  await page.route('**/api/agent-runtime/helpdesk',route=>route.request().postDataJSON()?.operation==='cloud-status'?route.fulfill({status:503,json:{error:'synthetic unavailable'}}):route.continue());
  await mobile.getByRole('button',{name:'Mac 준비 상태 다시 확인',exact:true}).click();await mobile.getByText('앱 데이터 저장소: 상태 확인 못함',{exact:true}).waitFor();await mobile.getByText('Supabase CLI: 계정 인증 확인 · 1개',{exact:true}).waitFor();await page.unroute('**/api/agent-runtime/helpdesk');
  await page.getByRole('button',{name:'도움받기',exact:true}).click();await page.getByRole('button',{name:'사용법이 궁금해요',exact:true}).click();await page.getByRole('button',{name:'첫 업무는 어디에 맡기나요?',exact:true}).click();await page.getByRole('heading',{name:'업무를 실제로 실행하는 곳',exact:true}).waitFor();assert.equal(answers.length,0);
  await page.getByRole('button',{name:'프로젝트·폴더 열기',exact:true}).click();await page.getByText('앱 화면: projects',{exact:true}).waitFor();await page.getByLabel('헬프데스크 질문').fill('인증 전 질문');await page.getByRole('button',{name:'보내기',exact:true}).click();await page.getByRole('log').getByText('AI 답변을 받으려면 Codex 또는 Claude를 연결해 주세요. 지금은 앱에 포함된 기본 안내로 도와드릴게요.',{exact:true}).waitFor();assert.equal(answers.length,0);
  let firstClaudeStatus=true,claudeInstructionApplies=0;
  await page.route('**/api/agent-runtime/agent-instructions',async route=>{
    const request=route.request().postDataJSON();
    // 2026-12-11: the card asks about every installed AI at once (mcpAgents); fail the first read after Claude signs in.
    if(firstClaudeStatus&&loginCalls>0&&request?.operation==='status'&&request.mcpAgents?.includes('claude')){
      firstClaudeStatus=false;
      return route.fulfill({status:503,json:{error:'synthetic startup delay'}});
    }
    if(request?.operation==='apply'&&request.mcpAgents?.includes('claude')&&++claudeInstructionApplies===1){
      const applied=await route.fetch();
      assert.equal(applied.status(),200);
      return route.fulfill({status:503,json:{error:'synthetic lost apply response'}});
    }
    return route.continue();
  });
  noAiInstalled=true;
  await host.handle({operation:'check'});
  noAiInstalled=false;
  const beforeAuth=helpdeskOperations.length;
  await page.getByRole('button',{name:'문제가 생겼어요',exact:true}).click();
  await page.getByRole('button',{name:'로그인이 안 돼요',exact:true}).click();
  await page.getByRole('button',{name:'Claude · 계정 연결 필요',exact:true}).click();
  assert.deepEqual(helpdeskOperations.slice(beforeAuth),['check']);
  assert.equal(loginCalls,0,'Entering AI setup checks CLI state without opening sign-in');
  await page.getByRole('button',{name:'Claude 공식 로그인 시작',exact:true}).click();
  await page.getByRole('button',{name:'Claude · 연결 확인됨',exact:true}).waitFor();assert.equal(loginCalls,1);assert.equal(answers.length,0);
  const instructions=page.getByRole('region',{name:'AI 공통 지침',exact:true}),integration=instructions.getByRole('switch',{name:'아젠투지 연동',exact:true}),translation=instructions.getByRole('switch',{name:'영어 번역 먼저 보여주기',exact:true}),applyInstructions=instructions.getByTestId('agent-instructions-apply');
  await instructions.getByText('설치 상태를 읽지 못했어요.',{exact:true}).waitFor();
  assert.equal(await applyInstructions.isDisabled(),true);
  assert.equal(existsSync(aiClaude),false);
  assert.equal(existsSync(claudeConfig),false);
  await instructions.getByRole('button',{name:'설치 상태 다시 확인',exact:true}).click();
  await instructions.getByText('아직 고르지 않았어요 · AI 설정 파일에 아무것도 넣지 않았어요.',{exact:true}).waitFor();assert.equal(existsSync(aiClaude),false);assert.equal(existsSync(claudeConfig),false);
  assert.equal(await integration.getAttribute('aria-checked'),'true');assert.equal(await translation.getAttribute('aria-checked'),'false');
  // Only Claude signed in here: the helpdesk check before sign-in saw Codex signed out and the Claude login re-checks Claude alone,
  // so Codex is listed but not offered (unticked, disabled) and 적용 connects Claude Code only.
  const codexPick=instructions.getByTestId('agent-instructions-mcp-pick-codex'),claudePick=instructions.getByTestId('agent-instructions-mcp-pick-claude');
  assert.equal(await codexPick.isChecked(),false);assert.equal(await codexPick.isDisabled(),true);assert.equal(await claudePick.isChecked(),true);
  await instructions.getByTestId('agent-instructions-mcp-codex').filter({hasText:'Codex · 로그인하면 연결할 수 있어요.'}).waitFor();
  assert.equal(await applyInstructions.textContent(),'적용하고 Claude Code MCP 연결');
  await applyInstructions.click();
  await instructions.getByText('적용 결과를 확인하지 못했어요.',{exact:true}).waitFor();
  assert.equal(await applyInstructions.isDisabled(),true);
  await instructions.getByRole('button',{name:'설치 상태 다시 확인',exact:true}).click();
  await instructions.getByText('켜져 있어요 · 아젠투지 연동',{exact:true}).waitFor();
  assert.equal(claudeInstructionApplies,1);
  assert.match(readFileSync(aiClaude,'utf8'),/AgentsToZ invocation:start/);assert.equal(readFileSync(aiClaude,'utf8').includes('English translation:'),false);
  await instructions.getByTestId('agent-instructions-mcp-claude').filter({hasText:'Claude Code · 연결됨'}).waitFor();
  // Codex is still signed out: 적용 installed the shared skill but no Codex MCP entry, so the row shows the incomplete pair and no 「연결 마치기」 until Codex signs in.
  await instructions.getByTestId('agent-instructions-mcp-codex').filter({hasText:'Codex · 스킬은 있지만 MCP 연결이 아직이에요 · 로그인하면 여기서 연결을 마칠 수 있어요.'}).waitFor();
  assert.equal(await instructions.getByTestId('agent-instructions-mcp-finish-codex').count(),0);
  assert.deepEqual(JSON.parse(readFileSync(claudeConfig,'utf8')).mcpServers.agentstoz_use,{command:mcpExecutable,args:[]});
  assert.equal(existsSync(join(aiHome,'.codex','config.toml')),false);
  await integration.click();assert.equal(await integration.getAttribute('aria-checked'),'false');await instructions.getByText('적용을 누르면 아젠투지가 넣은 부분만 지우고, 내가 쓴 내용은 그대로 둬요.',{exact:true}).waitFor();
  await applyInstructions.click();await instructions.getByText('꺼져 있어요 · AI 설정 파일에 아젠투지 지침이 없어요.',{exact:true}).waitFor();assert.equal(readFileSync(aiClaude,'utf8'),'');assert.equal(existsSync(join(aiHome,'.claude','skills','agentstoz')),false);
  assert.deepEqual(JSON.parse(readFileSync(claudeConfig,'utf8')).mcpServers.agentstoz_use,{command:mcpExecutable,args:[]});
  await page.screenshot({path:join(output,engineName+'-'+width+'-ai-instructions.png'),fullPage:true});
  await page.getByRole('button',{name:'질문으로 돌아가기',exact:true}).click();
  const question=page.getByLabel('헬프데스크 질문'),send=page.getByRole('button',{name:'보내기',exact:true});await question.fill('프로젝트 작업을 처음 시작하려면?');await send.click();await page.getByRole('log').getByText('첫 업무 시작 프로젝트·폴더를 열고 해당 워크룸에서 첫 업무를 시작하세요. <script>unexpected()</script>',{exact:true}).waitFor();
  const layout=await page.evaluate(()=>{const log=document.querySelector('[role=log]'),input=document.querySelector('textarea');return {logHeight:log.clientHeight,inputBottom:input.getBoundingClientRect().bottom,height:innerHeight}});assert.ok(layout.logHeight>200,'conversation has room to read');assert.ok(layout.inputBottom<layout.height,'composer stays visible');
  await question.fill('조합 중');await question.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true});assert.equal(answers.length,1,'Korean IME Enter does not send');await question.fill('줄 하나');await question.press('Shift+Enter');assert.equal(answers.length,1,'Shift+Enter keeps a new line');assert.equal(answers.length,1);assert.equal(await page.locator('script:not([src])').count(),0);
  loseAck=true;await question.fill('기억은 어디에 저장되나요?');await send.click();await page.getByRole('alert').waitFor();assert.equal(await question.inputValue(),'기억은 어디에 저장되나요?');await page.getByRole('button',{name:'같은 요청 결과 확인',exact:true}).click();await page.waitForFunction(()=>document.querySelector('textarea')?.value==='');assert.equal(answers.length,2);
  await page.reload();await page.getByRole('log').getByText('기억은 어디에 저장되나요?',{exact:true}).waitFor();assert.equal(answers.length,2);await page.getByRole('button',{name:'AI 연결 확인',exact:true}).click();await page.getByRole('combobox').selectOption('claude');
  authenticated=false;await page.getByRole('button',{name:'AI 연결 확인',exact:true}).click();await question.fill('다시 왔는데 어디부터 보나요?');await page.getByRole('button',{name:'보내기',exact:true}).click();assert.equal(answers.length,2);assert.ok((await page.getByRole('log').innerText()).endsWith('AI 연결하기'),'new local guidance follows old answers');
  await page.getByRole('button',{name:'사용법이 궁금해요',exact:true}).click();assert.ok((await page.getByRole('log').innerText()).endsWith('프로젝트·폴더 열기'),'new guide follows history');
  authenticated=true;await page.getByRole('button',{name:'AI 연결 확인',exact:true}).click();
  hold=true;await question.fill('중지할 질문');await send.click();await page.getByRole('button',{name:'진행 중인 지원 요청 중지',exact:true}).click();await page.getByRole('log').getByText('중지했습니다. 자동으로 다시 보내지 않습니다.',{exact:true}).waitFor();await page.reload();await page.getByRole('log').getByText('중지할 질문',{exact:true}).waitFor();assert.equal(answers.length,3);
  onlyClaude=true;
  await page.getByRole('button',{name:'AI 연결 확인',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('select[aria-label="도움을 받을 AI"]')?.value==='claude');
  assert.deepEqual(host.status().connections,{codex:'signed-out',claude:'ready'});
  assert.equal(answers.length,3,'Selecting the one authenticated provider does not submit a question');

  await page.getByRole('navigation',{name:'헬프데스크 준비 단계'}).getByRole('button',{name:'프로그램',exact:true}).click();
  const expectedAI=['agy','claude','codex','git','hermes','node'];
  expectedAI.forEach(tool=>installed.delete(tool));
  const beforeAI=installs.length;
  await page.getByRole('button',{name:'AI 도구 한 번에 준비',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="mac-setup-panel"]')?.textContent.includes('프로그램 실행을 확인했습니다.'));
  assert.deepEqual(installs.slice(beforeAI).sort(),expectedAI);
  assert.equal(loginCalls,1,'A one-click installation never signs into or charges an AI provider');
  await page.getByRole('navigation',{name:'헬프데스크 준비 단계'}).getByRole('button',{name:'도움받기',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.deepEqual(errors,[]);await page.screenshot({path:join(output,engineName+'-'+width+'.png'),fullPage:true});results.push({engine:engineName,width,passed:true,journeys:['beginner-chat-first-three-intents','visible-composer','IME-and-newline-guard','batch-required-six-once','optional-vercel','signup-not-authentication','provider-verified-email-no-app-typing','required-account-and-cloud-gates','dedicated-cloud-one-create-schema-verify-save','pre-auth-local-guide','official-login-one','explicit-AI-answer','lost-ack-readback','reopen-no-replay','cancel-owned-request','plain-text-answer','narrow-app-action','ai-instructions-consent-install-remove','devices-one-device-skip','devices-installed-no-signup','devices-missing-signup-choice','devices-peer-same-account','devices-test-same-id-after-reopen','devices-test-explicit-confirm','devices-test-stale-list-not-unknown']});console.log(engineName+'-'+width+': helpdesk journeys passed');
 }finally{await browser?.close();browser=null;await host.shutdown();await cloud.shutdown();if(setup.status().view.active)await setup.act({operation:'cancel',expectedRevision:setup.status().view.revision});server.stop(true);}
}
}finally{
  try{
    await browser?.close();
    writeFileSync(join(output,'results.json'),JSON.stringify({source:'real-host-real-components-synthetic-auth-installers-AI',results},null,2));
    rmSync(root,{recursive:true,force:true});
  }finally{
    await assistScreens.exited;
  }
}
if(assistScreens.exitCode!==0)throw new Error('helpdesk assist screens failed');
