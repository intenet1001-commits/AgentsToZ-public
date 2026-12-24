import {afterAll,beforeAll,expect,test} from 'bun:test';
import {mkdirSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createCliAccountsApiFixture} from './fixtures/cliAccountsApi';
import {CLI_ACCOUNT_DIRECTORY_CHANGED,HOST_CLI_ACCOUNT_ID} from '../src/cliAccountProtocol';
import {submissionDigest} from '../src/workroomSubmissionProtocol';

let f:Awaited<ReturnType<typeof createCliAccountsApiFixture>>;
beforeAll(async()=>{f=await createCliAccountsApiFixture();},60_000);afterAll(async()=>{await f?.close();});
const accounts='/api/agent-runtime/terminals/accounts';
const terminal='/api/agent-runtime/terminals';
const providerApps='/api/agent-runtime/external-provider-apps';
const rid=()=>crypto.randomUUID();
test('account registration, official login adapter, project selection and MCP starts meet the real API',async()=>{
  for(const agent of ['codex','claude']) {
    const first=await f.post(accounts,{operation:'create',agent,label:agent+' 업무',requestId:rid()});expect(first.status).toBe(200);
    const id=first.body.accounts[1].id;
    expect(JSON.stringify(first.body)).not.toContain(f.home);
    const request={operation:'accounts',accountAction:'select',agent,targetId:'account-project',accountId:id,requestId:rid()};
    expect((await f.post(terminal,request)).status).toBe(400);
    const login=await f.post(accounts,{operation:'login',accountId:id,requestId:rid()});expect(login.status).toBe(200);
    let state:any;
    for(const deadline=Date.now()+5000;Date.now()<deadline;await Bun.sleep(25)){
      state=(await f.post(accounts,{operation:'list',agent})).body.accounts.find((s:any)=>s.id===id);
      if(state.authState==='signed-in')break;
    }
    expect(state).toMatchObject({authState:'signed-in',loginState:'idle'});
    const listed=await f.call('list_workroom_accounts',{portId:'account-project',agent});expect(listed).toMatchObject({success:true,accounts:{selectedAccountId:HOST_CLI_ACCOUNT_ID}});
    const selected=await f.call('select_workroom_account',{portId:'account-project',agent,accountId:id,requestId:rid()});expect(selected).toMatchObject({success:true,accounts:{selectedAccountId:id}});
    const launched=await f.call('start_workroom_session',{portId:'account-project',agent,surface:'internal',accountId:id,requestId:rid(),foreground:false});expect(launched).toMatchObject({success:true,session:{accountId:id,accountLabel:agent+' 업무'}});
    const list=(await f.post(terminal,{operation:'list',requestId:rid()})).body;
    expect(list.sessions.find((s:any)=>s.id===launched.session.id).accountId).toBe(id);
    const host=await f.call('start_workroom_session',{portId:'account-project',agent,surface:'internal',accountId:HOST_CLI_ACCOUNT_ID,reuse:true,requestId:rid(),foreground:false});
    expect(host).toMatchObject({success:true,reused:false,session:{accountId:HOST_CLI_ACCOUNT_ID}});
    const reused=await f.call('start_workroom_session',{portId:'account-project',agent,surface:'internal',accountId:id,reuse:true,requestId:rid(),foreground:false});expect(reused.session.id).toBe(launched.session.id);
    await f.post(terminal,{operation:'close',sessionId:launched.session.id,requestId:rid()});await f.post(terminal,{operation:'close',sessionId:host.session.id,requestId:rid()});
    expect(JSON.stringify(selected)).not.toContain('private@example.invalid');expect(JSON.stringify(selected)).not.toContain(f.home);
  }
},30_000);
test('management route is exact and localhost control cannot turn an account ID into a path or login token',async()=>{
  expect((await fetch(f.baseUrl+accounts)).status).toBeGreaterThanOrEqual(400);
  expect((await f.post(accounts+'?x=1',{operation:'list',agent:'codex'})).status).toBeGreaterThanOrEqual(400);
  expect((await f.post(accounts,{operation:'login',accountId:'../../auth.json',requestId:rid()})).status).toBe(400);
  expect((await f.post(accounts,{operation:'create',agent:'codex',label:'B',requestId:rid(),credentials:{token:'SECRET'}})).status).toBe(400);
});
test('external provider app management admits only app IDs and registered target IDs, with no query', async()=>{
  expect((await f.post(providerApps+'?app=omher',{app:'omher'})).status).toBe(403);
  expect((await f.post(providerApps,{app:'omher',cwd:'/tmp'})).status).toBe(process.platform==='darwin'?400:501);
  expect((await f.post(providerApps,{app:'omher',targetId:'unknown-project-123'})).status).toBe(process.platform==='darwin'?409:501);
});
test('omher agent choice admits only the three launcher agents for a registered target', async()=>{
  if (process.platform !== 'darwin') return;
  for (const agent of ['oh-my-hermes','hermes','Codex','codex;open -a Calculator',['codex'],{cli:'codex'},null,''])
    expect((await f.post(providerApps,{app:'omher',targetId:'account-project',agent})).status).toBe(400);
  // A named agent needs a project, and never rides a profile operation.
  for (const agent of ['claude','codex','omh']) {
    expect((await f.post(providerApps,{app:'omher',agent})).status).toBe(400);
    expect((await f.post(providerApps,{app:'omher',targetId:'account-project',operation:'bots',agent})).status).toBe(400);
    expect((await f.post(providerApps,{app:'omher',targetId:'unknown-project-123',agent})).status).toBe(409);
  }
  expect((await f.post(providerApps+'?agent=codex',{app:'omher',targetId:'account-project'})).status).toBe(403);
});
test('omher prepares the chosen profile for the exact project without changing its saved default', async()=>{
  if (process.platform !== 'darwin') return;
  const defaultHome = join(f.home, '.hermes');
  const profileHome = join(defaultHome, 'profiles', 'review-bot');
  mkdirSync(profileHome, {recursive: true});
  for (const home of [defaultHome, profileHome]) writeFileSync(join(home, 'config.yaml'), 'model: fixture\n');
  const omh = join(f.home, '.local', 'bin', 'omh');
  writeFileSync(omh, '#!/bin/sh\npwd -P\nprintf "%s\\n" "$HERMES_HOME"\n', {mode: 0o700});
  const target = {app: 'omher', targetId: 'account-project-other'};
  expect((await f.post(providerApps, {...target, operation: 'register-bot', profile: 'default'})).status).toBe(200);
  const launch = await f.post(providerApps, {...target, operation: 'bot-command', profile: 'review-bot'});
  expect(launch.status).toBe(200);
  const run = Bun.spawnSync(['/bin/sh', '-c', launch.body.command]);
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString().trim().split('\n')).toEqual([join(f.home, 'other-project'), profileHome]);
  expect((await f.post(providerApps, {...target, operation: 'bots'})).body.selected).toBe('default');
  expect((await f.post(providerApps, {...target, operation: 'bot-command', profile: 'missing'})).status).toBe(409);
});
test('replaced profile refuses new tasks until an explicit project choice, and the existing terminal keeps its account',async()=>{
  const project='account-project-other',agent='codex';
  const created=await f.post(accounts,{operation:'create',agent,label:'복구 검사 계정',requestId:rid()});
  expect(created.status).toBe(200);
  const id=created.body.accounts.find((item:{label:string})=>item.label==='복구 검사 계정').id;
  const folder=join(f.data,'cli-accounts-v1',id);
  // The fake Codex status command uses this empty marker, never real credentials.
  writeFileSync(join(folder,'signed-in'),'');
  const pick=(accountId:string)=>f.post(terminal,{operation:'accounts',accountAction:'select',agent,targetId:project,accountId,requestId:rid()});
  const start=()=>f.post(terminal,{operation:'start',targetId:project,agent,cols:80,rows:24,requestId:rid()});
  const list=()=>f.post(terminal,{operation:'list',requestId:rid()});
  expect((await pick(id)).status).toBe(200);
  const existing=await start();
  expect(existing.status).toBe(200);
  expect(existing.body.session).toMatchObject({accountId:id,state:'running'});
  try {
    renameSync(folder,folder+'.original');
    mkdirSync(folder,{mode:0o700});
    writeFileSync(join(folder,'signed-in'),'');
    const rejected=await start();
    expect(rejected.status).toBe(400);
    expect(rejected.body).toMatchObject({error:CLI_ACCOUNT_DIRECTORY_CHANGED});
    const receiptId=rid(),draft=Buffer.from('실행하면 안 되는 첫 요청\r');
    const receipted=await f.post(terminal,{operation:'submission',requestId:rid(),submission:{
      phase:'single',id:receiptId,bytes:draft.length,digest:submissionDigest(draft),data:draft.toString('base64'),
      launch:{targetId:project,agent,cols:80,rows:24},
    }});
    expect(receipted.body).toMatchObject({error:CLI_ACCOUNT_DIRECTORY_CHANGED});
    const receipt=await f.post(terminal,{operation:'submission',requestId:rid(),submission:{phase:'status',id:receiptId}});
    expect(receipt.body.submission).toMatchObject({id:receiptId,state:'rejected'});
    const selection=await f.post(terminal,{operation:'accounts',accountAction:'list',agent,targetId:project,requestId:rid()});
    expect(selection.body.accounts.selectedAccountId).toBe(id);
    expect((await list()).body.sessions.filter((session:{targetId:string})=>session.targetId===project)).toHaveLength(1);
    expect((await pick(HOST_CLI_ACCOUNT_ID)).body.accounts.selectedAccountId).toBe(HOST_CLI_ACCOUNT_ID);
    const fallback=await start();
    expect(fallback.status).toBe(200);
    expect(fallback.body.session).toMatchObject({accountId:HOST_CLI_ACCOUNT_ID,state:'running'});
    await f.post(terminal,{operation:'close',sessionId:fallback.body.session.id,requestId:rid()});
    expect((await list()).body.sessions.find((session:{id:string})=>session.id===existing.body.session.id)).toMatchObject({accountId:id,state:'running'});
  } finally {
    await f.post(terminal,{operation:'close',sessionId:existing.body.session.id,requestId:rid()});
  }
},30_000);
