import {afterEach,expect,test} from 'bun:test';
import {existsSync,mkdtempSync,rmSync,readFileSync,writeFileSync,statSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HelpdeskHost,readHelpdeskRequest,type HelpdeskEffects} from '../src/helpdeskHost';
import {HELPDESK_CLAUDE_ARGS,createHelpdeskClaude} from '../src/helpdeskClaude';
import {HELPDESK_GUIDES,HELPDESK_MOBILE_GUIDES,helpdeskAnswerText,helpdeskPrompt,isMacHelpdeskSurface} from '../src/helpdeskKnowledge';
import {matchHelpdeskDevGuide} from '../src/helpdeskDevGuides';

test('helpdesk routes repeated Paseo approvals to the task-scoped workflow in either language',()=>{
 for(const question of ['파세오 팀 작업에서 승인을 계속 눌러야 해요','Paseo keeps asking me to click Accept']){
  expect(matchHelpdeskDevGuide(question)?.id).toBe('dev-paseo-task-approval');
 }
});
import {AGENT_RUNTIME_MAX_PROMPT_BYTES} from '../src/agentRuntimeProtocol';
import {NATIVE_PORTAL_CALLBACK} from '../src/nativePortalOAuth';
import {macSetupCommand,waitForMacSetupPrerequisite} from '../src/macSetupEffects';
import {MacSetupHost} from '../src/macSetupHost';
const dirs:string[]=[],hosts:HelpdeskHost[]=[];
afterEach(async()=>{for(const h of hosts.splice(0))await h.shutdown();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const temporary=()=>{const d=mkdtempSync(join(tmpdir(),'atz-helpdesk-'));dirs.push(d);return d;};
function fixture(){const dir=temporary(),calls:string[]=[];const effects:HelpdeskEffects={check:async()=> 'ready',answer:async(_p,prompt)=>{calls.push(prompt);return '프로젝트·폴더에서 등록한 뒤 워크룸을 여세요.';},loginClaude:async()=>{},context:()=>({platform:'darwin',programs:[{id:'codex',state:'installed'}]})};const host=new HelpdeskHost(dir,effects);hosts.push(host);return {dir,calls,effects,host};}
const ask=(h:HelpdeskHost,question='첫 업무는 어디에서 하나요?',requestId=crypto.randomUUID())=>({operation:'ask',provider:'codex',question,requestId,expectedRevision:h.status().revision});
async function settle(h:HelpdeskHost){for(let i=0;i<300;i++){if(!h.status().jobs.some(j=>j.state==='running'))return h.status();await Bun.sleep(2);}throw Error('test did not settle');}
test('pre-auth FAQ works without AI; ask requires checked authentication and strict fixed operations',async()=>{
 const f=fixture();expect(HELPDESK_GUIDES.length).toBeGreaterThan(5);expect(f.calls).toEqual([]);
 await expect(f.host.handle(ask(f.host))).rejects.toThrow('인증');
 await expect(f.host.handle({...ask(f.host),command:'touch unexpected'})).rejects.toThrow('지원하지');
 await expect(f.host.handle({operation:'status',provider:'codex'})).rejects.toThrow();
 expect(f.host.status().jobs).toEqual([]);expect(f.calls).toEqual([]);
});
test('lost admission acknowledgement and completed replay keep exactly one AI call and one private record',async()=>{
 const f=fixture();await f.host.handle({operation:'check'});const request=ask(f.host);
 await f.host.handle(request);await f.host.handle(request);await settle(f.host);await f.host.handle(request);
 expect(f.calls.length).toBe(1);expect(f.host.status().jobs.length).toBe(1);expect(f.host.status().jobs[0]?.state).toBe('answered');
 await expect(f.host.handle({...request,question:'다른 지시'})).rejects.toThrow('내용');
 expect(statSync(join(f.dir,'support-history.json')).mode&0o777).toBe(0o600);
 expect(f.host.status().jobs[0]).not.toHaveProperty('fingerprint');
});
test('one admitted request wins a concurrent revision; cancel aborts only that owned job',async()=>{
 const f=fixture();let started=false;f.effects.answer=(_p,p,signal)=>{f.calls.push(p);started=true;return new Promise((_r,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));};
 await f.host.handle({operation:'check'});const a=ask(f.host),b=ask(f.host);const results=await Promise.allSettled([f.host.handle(a),f.host.handle(b)]);
 expect(results.filter(r=>r.status==='fulfilled').length).toBe(1);while(!started)await Bun.sleep(2);
 const job=f.host.status().jobs[0]!;await f.host.handle({operation:'cancel',id:'another-request'});expect(f.host.status().jobs[0]?.state).toBe('running');
 await f.host.handle({operation:'cancel',id:job.id});expect(f.host.status().jobs[0]?.state).toBe('cancelled');expect(f.calls.length).toBe(1);
});
test('restart recovery marks a dead owner interrupted and never repeats its question',async()=>{
 const f=fixture();await f.host.handle({operation:'check'});const request=ask(f.host);await f.host.handle(request);await settle(f.host);
 const file=join(f.dir,'support-history.json'),record=JSON.parse(readFileSync(file,'utf8'));record.ownerPid=2147483000;record.jobs[0].state='running';writeFileSync(file,JSON.stringify(record),{mode:0o600});
 const next=new HelpdeskHost(f.dir,f.effects);hosts.push(next);await next.recoverInterrupted();expect(next.status().jobs[0]?.state).toBe('interrupted');
 await next.handle(request);expect(f.calls.length).toBe(1);
});
test('a live owner remains pending; corrupt or symlinked originals are preserved',async()=>{
 const f=fixture();await f.host.handle({operation:'check'});await f.host.handle(ask(f.host));await settle(f.host);
 const file=join(f.dir,'support-history.json'),record=JSON.parse(readFileSync(file,'utf8'));record.ownerPid=process.pid;record.jobs[0].state='running';writeFileSync(file,JSON.stringify(record),{mode:0o600});
 const next=new HelpdeskHost(f.dir,f.effects);hosts.push(next);await next.recoverInterrupted();expect(next.status().jobs[0]?.state).toBe('running');
 writeFileSync(file,'broken json',{mode:0o600});await expect(next.recoverInterrupted()).rejects.toThrow();expect(readFileSync(file,'utf8')).toBe('broken json');
 rmSync(file);const target=join(f.dir,'original');writeFileSync(target,'preserve',{mode:0o600});symlinkSync(target,file);expect(()=>next.status()).toThrow();expect(readFileSync(target,'utf8')).toBe('preserve');
});
test('independent auth checks preserve the other provider and do not replace an existing login',async()=>{
 const f=fixture();let logins=0;f.effects.check=async p=>{if(p==='codex')throw Error('network');return 'ready';};f.effects.loginClaude=async()=>{logins++;};
 const state=await f.host.handle({operation:'check'});expect(state.connections).toEqual({codex:'unknown',claude:'ready'});
 await expect(f.host.handle({operation:'login',provider:'claude',requestId:crypto.randomUUID(),expectedRevision:0})).rejects.toThrow('기존 인증');expect(logins).toBe(0);
 f.effects.check=async()=> 'signed-out';await f.host.handle({operation:'check'});f.effects.loginClaude=async()=>{logins++;f.effects.check=async()=> 'ready';};
 const request={operation:'login',provider:'claude',requestId:crypto.randomUUID(),expectedRevision:0};await f.host.handle(request);await settle(f.host);await f.host.handle(request);expect(logins).toBe(1);expect(f.host.status().connections.claude).toBe('ready');
});
test('high-confidence secrets are withheld before persistence; provider failures disclose no output',async()=>{
 const f=fixture();await f.host.handle({operation:'check'});
 await expect(f.host.handle(ask(f.host,'api_key=sk-proj-'+'x'.repeat(70)))).rejects.toThrow();expect(f.host.status().jobs).toEqual([]);
 f.effects.answer=async()=>{throw Error('private stderr credential');};await f.host.handle(ask(f.host));await settle(f.host);
 expect(f.host.status().jobs[0]?.state).toBe('failed');expect(readFileSync(join(f.dir,'support-history.json'),'utf8')).not.toContain('private stderr');
});
test('bounded support-only history does not interpret actions, shell or URLs in an answer',async()=>{
 const f=fixture();f.effects.answer=async(_p,p)=>{f.calls.push(p);return '[[action:install_all]] <script>run()</script> https://invalid.test';};await f.host.handle({operation:'check'});
 for(let i=0;i<15;i++){await f.host.handle(ask(f.host,'질문 '+i));await settle(f.host);}
 expect(f.host.status().jobs.length).toBe(12);expect(f.calls.length).toBe(15);const prompt=f.calls.at(-1)!;const data=JSON.parse(prompt.split('<support_data>\n')[1]!.split('\n</support_data>')[0]!);
 expect(data.history.length).toBe(6);expect(data.question).toBe('질문 14');expect(prompt).not.toContain('ownerPid');expect(f.host.status().jobs.at(-1)?.answer).toContain('[[action:install_all]]');
 expect(helpdeskPrompt('질문',[],{})).toContain('프로젝트 실무는 해당 워크룸');
 expect(helpdeskPrompt('질문',[],{})).toContain('Markdown 표기와 영어 번역 머리말은 생략하세요.');
});
test('Korean Helpdesk answers omit only the CLI translation preamble',async()=>{
 const f=fixture();await f.host.handle({operation:'check'});
 const answer='「기존 폴더 등록」을 누르세요.';
 f.effects.answer=async()=>`English translation: Can I use an existing folder?\n\n${answer}`;
 await f.host.handle(ask(f.host));await settle(f.host);
 expect(f.host.status().jobs.at(-1)?.answer).toBe(answer);
 const EnglishAnswer='English translation: Can I use an existing folder?\n\nOpen the existing folder.';
 f.effects.answer=async()=>EnglishAnswer;
 await f.host.handle(ask(f.host));await settle(f.host);
 expect(f.host.status().jobs.at(-1)?.answer).toBe(EnglishAnswer);
});
test('Helpdesk answers display heading and emphasis as plain text while keeping code samples literal',()=>{
 const literal=['```sh','# example **comment**','printf "%s" "**value**"','```'].join('\n');
 const answer='## 다음 단계\n**모바일 연결**을 열고 `example/**/file`을 확인하세요.\n'+literal+'\n<script>text</script>';
 expect(helpdeskAnswerText(answer)).toBe('다음 단계\n모바일 연결을 열고 `example/**/file`을 확인하세요.\n'+literal+'\n<script>text</script>');
});
test('short questions fit the Codex input limit even when the full guide catalog overflows',()=>{
 const question='프로젝트 이름에 공백이 있어도 등록할 수 있나요? 이미 있는 폴더를 등록할 때 확인할 점도 한 가지만 알려 주세요.';
 const prompt=helpdeskPrompt(question,[],{platform:'darwin',programs:[]});
 expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(AGENT_RUNTIME_MAX_PROMPT_BYTES);
 expect(prompt).toContain('[project]');
 expect(prompt).toContain('[dev-first-local-project]');
 expect(prompt).toContain('프로젝트 이름에 공백이 있어도 등록할 수 있습니다.');
 expect(JSON.parse(prompt.split('<support_data>\n')[1]!.split('\n</support_data>')[0]!).question).toBe(question);
});
test('long Korean questions and history preserve the requested Google and LTE guidance within the byte limit',()=>{
 const question=('Cloudflare 사설망 LTE와 Google OAuth Desktop app JSON을 어떻게 설정하나요? '+'가'.repeat(2000)).slice(0,2000);
 const history=Array.from({length:5},(_,i)=>({question:'질'.repeat(1900)+i,answer:'답'.repeat(3000)}));
 history.push({question:'Google OAuth JSON을 이미 받았어요.',answer:'서비스 계정에서 연결하세요.'});
 const prompt=helpdeskPrompt(question,history,{platform:'darwin',programs:[]});
 expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(AGENT_RUNTIME_MAX_PROMPT_BYTES);
 expect(prompt).toContain('[gws]');
 expect(prompt).toContain('Mac 화면 연결 안내 · Cloudflare 사설망 연결 준비');
 const data=JSON.parse(prompt.split('<support_data>\n')[1]!.split('\n</support_data>')[0]!);
 expect(data.question).toBe(question);
 expect(data.history.at(-1)).toEqual(history.at(-1));
 expect(data.history.length).toBeLessThan(history.length);
});
test('the shared Gmail setup guide covers service signup and distinguishes the two Google JSON destinations',()=>{
 const question='구글 이메일 하나로 버셀, 수파베이스, 클라우드플레어, 깃허브, 구글 워크스페이스 가입할 수 있나요?';
 const guide=matchHelpdeskDevGuide(question);
 expect(guide?.id).toBe('dev-service-account-preparation');
 expect(guide?.text).toContain('Desktop app OAuth JSON은 「Google Workspace 가입·연결」');
 expect(guide?.text).toContain('「모바일 연결」에 별도의 Web application OAuth JSON');
 expect(guide?.text).toContain('Zero Trust 조직');
 expect(helpdeskPrompt(question,[],null)).toContain(guide!.text);
 expect(matchHelpdeskDevGuide('버셀 웹앱에서 구글 오오스 설정은 어떻게 해요?')?.action).toBe('web-portal');
 expect(matchHelpdeskDevGuide('Fix redirect_uri_mismatch on the Vercel portal')?.id).toBe('dev-web-portal-google');
 expect(matchHelpdeskDevGuide('Google Workspace 계정의 OAuth JSON은 어떻게 연결하나요?')?.id).toBe('dev-google-workspace-account');
 const workspace=matchHelpdeskDevGuide('구글 웍스페이스 cli등록된게 잘안돼요');
 expect(workspace?.id).toBe('dev-google-workspace-account');
 expect(workspace?.text).toContain('프로젝트 Drive 읽기 확인');
 const workspacePrompt=helpdeskPrompt('구글 웍스페이스 cli등록된게 잘안돼요',[],null);
 expect(workspacePrompt).toContain(workspace!.text);
 expect(workspacePrompt).toContain('파일 및 폴더');
 expect(matchHelpdeskDevGuide('Gmail로 GitHub 계정을 연결했는데 인증이 실패해요')?.id).toBe('dev-github-recovery');
});
test('Git and CLI folder access failures select the macOS recovery guide',()=>{
 const question='첫 프로젝트에서 Git 오류가 나요. Operation not permitted';
 const guide=matchHelpdeskDevGuide(question);
 expect(guide?.id).toBe('dev-project-folder-access');
 expect(helpdeskPrompt(question,[],null)).toContain(guide!.text);
 expect(guide?.text).toContain('시스템 설정 → 개인정보 보호 및 보안 → 파일 및 폴더');
 expect(guide?.text).toContain('원래 프로젝트');
 expect(matchHelpdeskDevGuide('새 Mac에서 Git 오류로 첫 프로젝트를 만들지 못했어요')?.id).toBe('dev-first-local-project');
});
test('an unconfirmed Git project points the user to project and worktree checks',()=>{
 const guide=matchHelpdeskDevGuide('Git에서 현재 프로젝트를 확인하지 못했습니다');
 expect(guide?.id).toBe('dev-project-git-lookup');
 expect(guide?.text).toContain('git rev-parse --show-toplevel');
 expect(guide?.text).toContain('git worktree list');
});
test('batch preparation includes required runtime once and preserves every existing program on resume',async()=>{
 const directory=temporary(),states=new Set<string>(),calls:string[]=[];const host=new MacSetupHost(directory,{probe:async id=>({id,state:states.has(id)?'installed':'missing',message:'fixture'}),install:async id=>{states.add(id);calls.push(id);},launch:async()=>{}},true);
 for(let i=0;i<2;i++){await host.act({operation:'start',selected:['git','codex','claude','github','supabase'],requestId:crypto.randomUUID(),expectedRevision:host.status().view.revision});for(let n=0;host.status().view.active&&n<300;n++)await Bun.sleep(2);}
 // Independent CLIs install while Node.js is prepared; each tool once, and Node.js-based CLIs only after it.
 expect([...calls].sort()).toEqual(['claude','codex','git','github','node','supabase']);for(const id of ['codex','claude'])expect(calls.indexOf(id)).toBeGreaterThan(calls.indexOf('node'));expect(host.status().view.active).toBe(false);
});
test('official Claude signed-out exit 1 is parsed; tool-free flags and literal argv preserve own authentication',async()=>{
 const dir=temporary(),exe=join(dir,'claude'),args=join(dir,'args'),logged=join(dir,'logged');
 writeFileSync(exe,`#!/bin/sh\nif [ "$1" = auth ]; then\n if [ "$2" = login ]; then /usr/bin/touch '${logged}'; exit 0; fi\n if [ -f '${logged}' ]; then /usr/bin/printf '{"loggedIn":true}'; else /usr/bin/printf '{"loggedIn":false}'; exit 1; fi\nelif [ "$1" = --help ]; then /usr/bin/printf '%s' '${HELPDESK_CLAUDE_ARGS.join(' ')}';\nelse /usr/bin/printf '%s\\n' "$@" > '${args}'; /usr/bin/printf '{"result":"실제 격리 CLI 응답","is_error":false}'; fi\n`,{mode:0o755});
 const claude=createHelpdeskClaude({home:dir,searchPaths:[dir]});expect(await claude.check()).toBe('signed-out');await claude.login(new AbortController().signal);expect(await claude.check()).toBe('ready');expect(await claude.answer('literal $(no shell)',new AbortController().signal)).toBe('실제 격리 CLI 응답');
 const argv=readFileSync(args,'utf8');for(const flag of ['--safe-mode','--restricted','--tools\n\n','--strict-mcp-config','--no-session-persistence'])expect(argv).toContain(flag);expect(argv).not.toContain('--bare');expect(argv).not.toContain('--dangerously-skip-permissions');expect(argv).toContain('literal $(no shell)');
});
test('OS prerequisite approval keeps the same queue waiting for an executable and respects cancellation',async()=>{
 let checks=0;await waitForMacSetupPrerequisite(async()=>({id:'git',state:++checks<3?'missing':'installed',message:''}),new AbortController().signal,500,1);expect(checks).toBe(3);
 const cancelled=new AbortController();const waiting=waitForMacSetupPrerequisite(async()=>({id:'git',state:'missing',message:''}),cancelled.signal,500,20);cancelled.abort();await expect(waiting).rejects.toThrow();
 await expect(waitForMacSetupPrerequisite(async()=>({id:'git',state:'missing',message:''}),new AbortController().signal,5,1)).rejects.toThrow('TIMEOUT');
});
test('only the auth status probe accepts exit 1; other commands fail and cancelled probes still fail',async()=>{
 const args=['-c','printf \'{"loggedIn":false}\'; exit 1'];await expect(macSetupCommand('/bin/sh',args,process.env)).rejects.toThrow();expect(await macSetupCommand('/bin/sh',args,process.env,undefined,2000,true,[0,1])).toContain('false');
 const abort=new AbortController();abort.abort();await expect(macSetupCommand('/bin/sh',args,process.env,abort.signal,2000,true,[0,1])).rejects.toThrow();
});
test('management route and native proxy expose only the authenticated POST path; entries remain distinct from Workroom execution',()=>{
 const root=join(import.meta.dir,'..'),api=readFileSync(join(root,'api-server.ts'),'utf8'),rust=readFileSync(join(root,'src-tauri/src/lib.rs'),'utf8'),app=readFileSync(join(root,'src/App.tsx'),'utf8');
 expect(api).toContain("url.pathname === '/api/agent-runtime/helpdesk'");expect(api).toContain("method === 'POST' && url.search === ''");expect(rust).toContain('"/api/agent-runtime/helpdesk"');expect(app).toContain('data-testid="helpdesk-open"');expect(app).toMatch(/action==='phone'\)\{\s*setShowInternetQrRemoteControl\(true\);/);
 expect(app).toMatch(/action==='ai-mcp'\)\{\s*setControlProfileReveal\(value=>\(\{detail:'connections',nonce:\(value\?\.nonce\?\?0\)\+1\}\)\);\s*setShowControlProfile\(true\);/);
 expect(app).toMatch(/action==='device-sync'\)\{\s*revealSettings\('data'\);/);
 expect(api).toContain("cwd:helpdeskDirectory");expect(api).toContain("executionMode:'read-only'");expect(api).toContain('helpdeskHost.shutdown()');
 expect(api).toContain('probe:createCodexLoginEffects(APP_DATA_DIR).probe');
 expect(api).toContain("const auth=await helpdeskAiAuth('codex')");
});
test('only the native Mac entry exposes Mac preparation; Windows and ordinary browsers retain their original setup',()=>{
 expect(isMacHelpdeskSurface(true,'MacIntel')).toBe(true);expect(isMacHelpdeskSurface(true,'Win32')).toBe(false);expect(isMacHelpdeskSurface(true,'Linux x86_64')).toBe(false);expect(isMacHelpdeskSurface(false,'MacIntel')).toBe(false);
});
test('the email-code guide marks the Magic Link code step as needing custom SMTP instead of dropping it',()=>{
 const tokenStep=HELPDESK_MOBILE_GUIDES.email.steps.find(step=>step.includes('{{ .Token }}'));
 // Measured 2026-11-10: a free project on the default mailer rejects template edits with 400.
 expect(tokenStep).toMatch(/^\(별도 SMTP 필요\)/);expect(tokenStep).toContain('무료 프로젝트는 메일 템플릿을 고칠 수 없습니다');
});
test('mobile Google setup includes the exact native return allowlist as well as the separate provider callback',()=>{
 const steps=HELPDESK_MOBILE_GUIDES.google.steps.join('\n');
 expect(steps).toContain(NATIVE_PORTAL_CALLBACK+'?state=*');
 expect(steps).toContain('Supabase의 Google Provider 화면에 표시되는 callback URL');
 expect(steps).toContain('Web application');
 expect(steps).toContain('설정 등록 확인과 실제 로그인 성공은 구분');
 expect(HELPDESK_MOBILE_GUIDES.google.description).toContain('로그인용 웹 클라이언트');
});
test('the HTTP reader rejects declared and streamed oversize input before parsing and rejects malformed UTF-8',async()=>{
 const request=(body:BodyInit,headers={})=>new Request('http://127.0.0.1/helpdesk',{method:'POST',headers,body});
 expect(await readHelpdeskRequest(request('{"operation":"status"}'))).toEqual({operation:'status'});
 await expect(readHelpdeskRequest(request('{}',{'content-length':'16001'}))).rejects.toThrow('너무');
 let cancelled=false;const stream=new ReadableStream<Uint8Array>({start(c){c.enqueue(new Uint8Array(16001));},cancel(){cancelled=true;}});await expect(readHelpdeskRequest(request(stream))).rejects.toThrow('너무');expect(cancelled).toBe(true);
 await expect(readHelpdeskRequest(request(new Uint8Array([255])))).rejects.toThrow();
});
// UX audit 2026-10-25: HELPDESK.md answered 「사용자 프로필은 어디에 있나요?」 but the in-app catalog — the only material the
// helpdesk AI gets — did not. Appended so the panel's fixed HELPDESK_GUIDES[1]/[6] shortcuts keep their guides.
test('the in-app catalog says where 아젠투지 설정 is, without calling OPS memory the user\'s own',()=>{
 const guide=HELPDESK_GUIDES.find(g=>g.id==='profile')!;
 expect(guide.question).toBe('사용자 프로필은 어디에 있나요?');
 expect(guide.text).toContain('도구 및 설정 → AI 대화·도구 → 아젠투지 설정');
 expect(guide.text).not.toMatch(/내 운영 프로필|나의 .*운영/);
 expect([HELPDESK_GUIDES[1].id,HELPDESK_GUIDES[6].id]).toEqual(['project','error']);
 expect(guide.text).toContain('장기기억 → 내 프로필');
 expect(guide.text).toContain('지시 원문');
 expect(helpdeskPrompt('프로필',[],{})).toContain('[profile] 내 프로필과 아젠투지 설정');
});

test('computer-use onboarding distinguishes native human approval, shared connections, and remote Screen',()=>{
 const guide=HELPDESK_GUIDES.find(g=>g.id==='computer-use')!;
 expect(guide.action).toBe('computer');expect(guide.text).toContain('도구 및 설정 → 화면 공유·원격 접속 → 컴퓨터 유즈');
 for(const phrase of ['본인이 승인','최대 10분','여러 대화','결과 불명','원격 화면 등록'])expect(guide.text).toContain(phrase);
 expect(helpdeskPrompt('컴퓨터 유즈 연결',[],{})).toContain('[computer-use] AI에 창 하나 맡기기');
});

test('reviewed DEV procedures are available in the bundled FAQ and the support prompt', async () => {
 const {HELPDESK_DEV_GUIDES,matchHelpdeskDevGuide}=await import('../src/helpdeskDevGuides');
 expect(matchHelpdeskDevGuide('제브 호출 한도는 누가 정하나요?')?.text).toContain('호출 한도는 TypeSafe가 정합니다.');
 expect(matchHelpdeskDevGuide('Jev 429')?.id).toBe('dev-jev-credential');
 expect(matchHelpdeskDevGuide('커뮤니티 관리 기기를 모바일로 지정하려면?')?.id).toBe('dev-mobile-community-approvals');
 expect(matchHelpdeskDevGuide('Buzz USE Hermes 모델 상태가 미확인입니다')?.id).toBe('dev-buzz-hermes-model-check');
 const ids=new Set(HELPDESK_GUIDES.map(guide=>guide.id));
 expect(ids.size).toBe(HELPDESK_GUIDES.length);
 for(const guide of HELPDESK_DEV_GUIDES){
  expect(ids.has(guide.id)).toBe(true);
  expect(helpdeskPrompt(guide.question,[],{})).toContain(`[${guide.id}] ${guide.title}`);
  expect(existsSync(join(import.meta.dir,'..',guide.source))).toBe(true);
 }
 expect(matchHelpdeskDevGuide('Gmail 앱 비밀번호 만들었는데 목록에 안 보여요')?.action).toBe('mail');
 expect(matchHelpdeskDevGuide('GitHub 인증에서 막혔어요')?.action).toBe('github');
 expect(matchHelpdeskDevGuide('헬프데스크에 연결은 되는데 답변이 안 와요')?.id).toBe('dev-helpdesk-ai-reply');
 const hallReport=matchHelpdeskDevGuide('iPhone에서 6시간 업무 보고가 안 보여요');
 expect(hallReport?.id).toBe('dev-hall-work-report');
 expect(hallReport?.action).toBe('rooms');
 expect(hallReport?.text).toContain('「현황 → 자동화」');
 expect(hallReport?.text).toContain('「응답 수집 중」');
 expect(matchHelpdeskDevGuide('업무보고 시각을 어떻게 바꿔요?')?.text).toContain('「아젠투지 대화 → 자리·선임 → 정기 업무보고 시각」');
 expect(hallReport?.text).toContain('「보고 시각 저장 (Touch ID)」');
 const wipe=matchHelpdeskDevGuide('아이폰에서 이 앱의 연결 정보 지우기 후 Mac이 응답하지 않았대요');
 expect(wipe?.id).toBe('dev-mobile-wipe-result');
 expect(wipe?.text).toContain('Mac의 연결 해제 결과를 각각 확인');
 expect(wipe?.text).toContain('새 연결에서 알림을 켜세요');
 const previousWorkspace=matchHelpdeskDevGuide('iPhone 업데이트 후 이전 버전의 작업 공간 연결이 떠요');
 expect(previousWorkspace?.id).toBe('dev-mobile-previous-project');
 expect(previousWorkspace?.action).toBe('phone');
 expect(previousWorkspace?.text).toContain('기존 Mac이 보이지 않을 때만');
 const registeredMac=matchHelpdeskDevGuide('워크룸에 작업할 기기를 연결하세요가 떠요');
 expect(registeredMac?.id).toBe('dev-mobile-workroom-saved-connection');
 expect(registeredMac?.text).toContain('「Mac 목록 열기」');
 expect(registeredMac?.text).toContain('「Mac → Mac 화면」');
 const folderTrust=matchHelpdeskDevGuide('Claude MCP에서 Not checked (folder not trusted)가 떠요');
 expect(folderTrust?.id).toBe('dev-local-agent-instructions');
 expect(folderTrust?.text).toContain('직접 만든 폴더이거나 내용을 확인하고 신뢰하는 폴더');
 expect(folderTrust?.text).toContain('/mcp에서 agentstoz_use');
 const agyLogin=matchHelpdeskDevGuide('agy 로그인에서 브라우저 코드를 어디에 붙여넣나요?');
 expect(agyLogin?.id).toBe('dev-antigravity-login');
 expect(agyLogin?.text).toContain('같은 Antigravity 터미널');
 expect(agyLogin?.text).toContain('「로그인됨」');
 expect(matchHelpdeskDevGuide('안티그래비디 계정을 추가하고 공식 로그인하려면?')?.id).toBe(agyLogin?.id);
 const agyMcp = matchHelpdeskDevGuide('Antigravity에서 아젠투지 MCP 도구가 안 보여요');
 expect(agyMcp?.id).toBe('dev-antigravity-mcp');
 expect(agyMcp?.action).toBe('ai-mcp');
 for(const step of ['설정 점검·갱신','이 Mac 설정 함께 쓰기','/mcp','agentstoz_use','프로필 조회 응답'])expect(agyMcp?.text).toContain(step);
 expect(matchHelpdeskDevGuide('agy 워크룸에서 MCP 도구로 프로젝트를 읽어줘')).toBeNull();
 expect(matchHelpdeskDevGuide('Antigravity와 Claude Code를 원클릭 설치할 수 있나요?')?.id).toBe('dev-mac-ai-preparation');
 expect(matchHelpdeskDevGuide('agy 워크룸에서 버그를 수정해 줘')).toBeNull();
 const hermesConsent=matchHelpdeskDevGuide('Hermes에서 Help improve Hermes?가 나와요');
 expect(hermesConsent?.id).toBe('dev-hermes-first-run-metrics');
 for(const step of ['워크룸 터미널','No thanks','/status','실제 답변'])expect(hermesConsent?.text).toContain(step);
 const hermesMcp=matchHelpdeskDevGuide('Hermes에서 아젠투지 MCP를 등록하려면?');
 expect(hermesMcp?.id).toBe('dev-hermes-mcp');
 expect(hermesMcp?.action).toBe('ai-mcp');
 for(const step of ['설정 점검·갱신','hermes mcp test agentstoz_use','프로필 응답','허용 프로젝트'])expect(hermesMcp?.text).toContain(step);
 expect(matchHelpdeskDevGuide('Hermes에서 MCP 도구로 프로젝트를 읽어줘')).toBeNull();
 expect(matchHelpdeskDevGuide('Hermes를 원클릭 설치하려면?')?.id).toBe('dev-mac-ai-preparation');
 const macApproval = matchHelpdeskDevGuide('다른 Mac의 Touch ID로 iPhone 워크룸 재인증을 승인하고 싶어요');
 expect(macApproval?.id).toBe('dev-workroom-mac-peer-approval');
 expect(macApproval?.text).toContain('「Touch ID로 승인」');
 expect(macApproval?.text).toContain('원래 iPhone에서 요청한 워크룸이 다시 열리면');
 expect(matchHelpdeskDevGuide('Google Workspace 계정을 연결하려면')?.id).toBe('dev-google-workspace-account');
 expect(matchHelpdeskDevGuide('그록봇에서 아젠투지 프로젝트 제어 방법')?.id).toBe('dev-grok-project-control');
 expect(matchHelpdeskDevGuide('iPhone UI 자동화 실패 후 WDA 연결')?.id).toBe('dev-iphone-ui-automation-recovery');
 const iosReauthorization=matchHelpdeskDevGuide('아이폰 13에서 xtext 인증을 다시 해야 하나요?');
 expect(iosReauthorization?.id).toBe('dev-iphone-ui-automation-recovery');
 for(const step of ['개발자 모드가 켜져 있으면','iPhone 승인 화면이 표시될 때','Mac의 CodeSign 단계','Xcode의 개발 서명 키','「실행 중」과 WDA 주소'])
  expect(iosReauthorization?.text).toContain(step);
 expect(matchHelpdeskDevGuide('IOS_AUTOMATION_DEVICE_LOCKED')?.id).toBe('dev-iphone-ui-automation-unlock');
 expect(matchHelpdeskDevGuide('iPhone UI 자동화를 시작하니 잠금을 풀라고 나와요')?.id).toBe('dev-iphone-ui-automation-unlock');
 const mobileSetup=matchHelpdeskDevGuide('아젠투지모바일 설정 안내가 필요해요');
 expect(mobileSetup?.id).toBe('dev-mobile-first-setup');
 expect(mobileSetup?.text).toContain('TestFlight');
 expect(mobileSetup?.text).toContain('양쪽의 6자리 코드를 대조');
 expect(matchHelpdeskDevGuide('Browser action receipt limit reached')?.id).toBe('dev-browser-receipt-batch');
 expect(matchHelpdeskDevGuide('오류 보고 자동으로 보내고 싶어요')?.action).toBe('developer-log');
 const teamsSetup = matchHelpdeskDevGuide('REMOTE_TEAMS_CONSENT_REQUIRED');
 expect(teamsSetup?.id).toBe('dev-remote-teams-setup');
 expect(teamsSetup?.action).toBe('dialogue');
 expect(teamsSetup?.text).toContain('「Teams 작업」');
 expect(teamsSetup?.text).toContain('→ Teams 원격 작업 허용 프로젝트」');
 expect(teamsSetup?.text).toContain('「현재 허용 상태 다시 읽기」');
 expect(matchHelpdeskDevGuide('Mac에서 원격 Teams 등록을 어떻게 하나요?')?.id).toBe(teamsSetup?.id);
 expect(matchHelpdeskDevGuide('네이티브 Teams 공통 인증 연결을 확인하세요.')?.id).toBe(teamsSetup?.id);
 expect(matchHelpdeskDevGuide('두 Mac의 Teams Git 기준 커밋을 확인하려면?')?.id).toBe(teamsSetup?.id);
 expect(matchHelpdeskDevGuide('WORKROOM_TEAM_SOURCE_MISMATCH')?.text).toContain('시작을 막는 변경');
 expect(matchHelpdeskDevGuide('Teams 작업을 시작해 줘')).toBeNull();
 expect(matchHelpdeskDevGuide('Windows에서 Teams 수신 권한을 등록하는 방법')?.id).toBe('dev-windows-teams-receiving');
 const windowsTeamsGuide=matchHelpdeskDevGuide('Windows가 OPS 목록에는 있는데 Teams 목록에는 안 보여요');
 expect(windowsTeamsGuide?.id).toBe('dev-windows-teams-receiving');
 expect(windowsTeamsGuide?.text).toContain('커뮤니티 등록에서 「Teams 작업」 권한');
 expect(matchHelpdeskDevGuide('Windows의 원격 컴퓨터 유즈 상태가 지원하지 않는다고 나와요')?.id).toBe('dev-windows-teams-receiving');
 const communityEntry=matchHelpdeskDevGuide('각 기기에서 커뮤니티에 어떻게 입장하나요?');
 expect(communityEntry?.id).toBe('dev-community-entry');
 expect(communityEntry?.text).toContain('「아젠투지 대화 참여 중」');
 const offlineReceiver=matchHelpdeskDevGuide('아젠투지 대화 기기 목록에 보이는데 OPS 수신이 오프라인이에요');
 expect(offlineReceiver?.id).toBe('dev-ops-receiving-offline');
 expect(offlineReceiver?.text).toContain('「다시 확인」으로 기존 OPS 승인');
 expect(offlineReceiver?.text).toContain('「OPS 수신 활성화」');
 expect(offlineReceiver?.text).toContain('「이 PC에 OPS 등록을 적용했습니다」');
 expect(offlineReceiver?.text).toContain('「같은 요청 확인」');
 expect(offlineReceiver?.text).toContain('기기별 완료 답변');
 expect(matchHelpdeskDevGuide('외부 MCP로 Vooy OPS 수신이 오프라인이에요')?.id).toBe('dev-external-ops-mcp');
 expect(matchHelpdeskDevGuide('Duet에서 업무보고가 대기 중이에요')?.text).toContain('원래 요청 번호');
 const windowsBrowserGuide=matchHelpdeskDevGuide('윈도우에서 아젠투지 브라우저를 열 수 없어요');
 expect(windowsBrowserGuide?.action).toBe('workroom');
 expect(windowsBrowserGuide?.text).toContain('내 Chrome 연결');
 expect(matchHelpdeskDevGuide('Mac에서 내장 AZ 브라우저를 열 수 없어요')).toBeNull();
 // T2: one AI conversation has a conversation number and an AI inbox number; the guide said only "selfSessionNumber",
 // so people handed the inbox number out as the conversation's. Korean copy uses 워크룸 and no raw field names.
 const sessionNumberGuide=matchHelpdeskDevGuide('외부 AI 앱에서 아젠투지 세션번호가 안 보여요');
 expect(sessionNumberGuide?.id).toBe('dev-external-session-number');
 for(const phrase of ['대화 번호','AI 메시지함 번호','자기 번호는 AI 메시지함 번호','대화를 깨우지 않습니다','다시 시작'])expect(sessionNumberGuide?.text).toContain(phrase);
 // Review TF4: only a tool connection older than 1.130.0 cannot see the inbox (the host reports it to the AI). A newer one
 // that predates this update still can, so restarting is asked only when the AI says its connection is the old one.
 expect(sessionNumberGuide?.text).toContain('AI가 「AgentsToZ 도구 연결이 예전 버전이라 AI 메시지함을 볼 수 없다」고 알려 주면');
 expect(sessionNumberGuide?.text).not.toContain('업데이트 전에 시작한 AI 대화는 메시지함을 보지 못하니');
 expect(sessionNumberGuide?.text).not.toMatch(/Workroom|selfSessionNumber|selfConversationNumber/);
 const opsMemoryGuide=matchHelpdeskDevGuide('CONTROL_PROFILE_REVIEW_REQUIRED');
 expect(opsMemoryGuide?.id).toBe('dev-shared-ops-memory-review');
 expect(opsMemoryGuide?.text).toContain('운영 기억 저장 후보');
 expect(matchHelpdeskDevGuide('공유 OPS 운영 기억 저장 검토')?.id).toBe(opsMemoryGuide?.id);
 const iphoneRetry=matchHelpdeskDevGuide('아이폰에서 아젠투지 브라우저 페이지가 안 열려요');
 expect(iphoneRetry?.id).toBe('dev-iphone-browser-retry');
 expect(iphoneRetry?.text).toContain('다시 열기');
 expect(matchHelpdeskDevGuide('iPhone에서 Safari 페이지가 안 열려요')).toBeNull();
 const panelReload=matchHelpdeskDevGuide('휴대폰 워크룸에서 화면을 불러오지 못했다고 나와요');
 expect(panelReload?.id).toBe('dev-mobile-panel-reload');
 expect(panelReload?.text).toContain('취소');
 expect(panelReload?.text).toContain('페이지 새로고침');
 const statusConnection=matchHelpdeskDevGuide('아이폰 현황에서 Mac이 응답하지 않아요');
 expect(statusConnection?.id).toBe('dev-mobile-status-connection');
 expect(statusConnection?.text).toContain('생체 인증으로 이어 열기');
 expect(statusConnection?.text).toContain('Mac 연결 다시 확인');
 expect(matchHelpdeskDevGuide('워크룸 화면을 불러오지 못했어요')).toBeNull();
 expect(matchHelpdeskDevGuide('프로젝트 만드는 방법 알려줘')).toBeNull();
});

test('matches the registered project native chat guide for both desktop apps', () => {
  for (const app of ['파세오', 'Orca']) {
    const guide = matchHelpdeskDevGuide(`AgentsToZ MCP에서 ${app} 채팅을 어떻게 열어요?`);
    expect(guide?.id).toBe('dev-native-project-chat');
    expect(guide?.text).toContain('대화 ID');
  }
});

test('routes Paseo Hermes setup trouble to the registration and recheck instructions', () => {
  const guide = matchHelpdeskDevGuide('파세오에서 헤르매스가 안 보여요');
  expect(guide?.id).toBe('dev-native-project-chat');
  expect(guide?.text).toContain('Hermes 다시 확인');
  expect(guide?.text).toContain('Paseo의 AI 목록');
});

test('explains how to check the actual project preview in Aside', () => {
  const guide = matchHelpdeskDevGuide('Aside에서 열기를 눌렀는데 프로젝트 페이지가 안 보여요');
  expect(guide?.id).toBe('dev-aside-project-preview');
  expect(guide?.text).toContain('최대 네 건');
  expect(guide?.text).toContain('대기 시간이 끝났거나 대기열이 가득 찼다면');
  expect(guide?.text).toContain('Aside 탭의 주소를 확인');
});

test('helps users find an Ego Lite project preview after the browser starts', () => {
  for (const question of [
    '에고라이트를 열었는데 프로젝트 페이지가 안 보여요',
    'My project URL did not show up after opening Ego Lite',
  ]) {
    const guide = matchHelpdeskDevGuide(question);
    expect(guide?.id).toBe('dev-ego-lite-project-preview');
    expect(guide?.text).toContain('같은 주소 다시 열기');
    expect(guide?.text).toContain('Ego Lite의 탭에서 주소가 실제로 열렸는지 확인');
  }
  expect(matchHelpdeskDevGuide('Ego Lite에서 계정 로그인하는 방법을 알려줘')).toBeNull();
});

test('explains when a local Mac Workroom can continue across an app reinstall', () => {
  const guide = matchHelpdeskDevGuide('Mac에서 앱을 재설치하면 실행 중인 워크룸을 이어 쓸 수 있나요?');
  expect(guide?.id).toBe('dev-mac-workroom-continuity');
  expect(guide?.action).toBe('workroom');
  expect(matchHelpdeskDevGuide('앱을 닫아도 워크룸이 계속 실행돼요?')?.id).toBe(guide?.id);
  for (const detail of ['앱을 닫아도 워크룸 계속 실행', '같은 Mac', 'CLI 계정', 'Mac을 재부팅하면']) {
    expect(guide?.text).toContain(detail);
  }
});

test('finds both desktop chat windows from the sidebar and preserves OPS troubleshooting', () => {
  for (const question of ['아젠투지봇 어디서 열어요?', 'Where can I open AgentsToZ Conversations?']) {
    const guide = matchHelpdeskDevGuide(question);
    expect(guide?.id).toBe('dev-desktop-chat-entry');
    expect(guide?.text).toContain('왼쪽 사이드바');
    expect(guide?.text).toContain('봇 만들기');
  }
  expect(matchHelpdeskDevGuide('아젠투지 대화를 열었는데 OPS 수신 연결이 오프라인이에요')?.id)
    .toBe('dev-ops-receiving-offline');
});
