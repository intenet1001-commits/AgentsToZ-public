import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PlatformCliStore} from '../src/platformCliStore';
import {PlatformCliHost} from '../src/platformCliHost';
import {PlatformCliOperations} from '../src/platformCliOperation';
import {validatePlatformCliRequest} from '../src/platformCliRequestValidation';
import {PlatformCliError} from '../src/platformCliProtocol';
import {projectReadFailure} from '../src/googleWorkspaceProjectRead';
const dirs:string[]=[];afterEach(()=>dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true})));
const rid=()=>crypto.randomUUID();
async function fixture(){const dir=mkdtempSync(join(tmpdir(),'atz-keychain-wait-'));dirs.push(dir);const vault=new Map<string,string>(),store=new PlatformCliStore(dir,{get:async id=>vault.get(id)??null,set:async(id,v)=>{vault.set(id,v);}}),host=new PlatformCliHost({store,executable:()=>'/fixture/gh',resolveProject:async id=>({id,cwd:dir,label:id}),run:async()=>({code:0,stdout:'{"login":"owner","id":1}',stderr:''})});const account=await store.create('github','Work account','ghp_'+'a'.repeat(40),rid());return {dir,store,host,account,ops:new PlatformCliOperations(host)};}
test('a blocked Keychain read returns an immediate waiting receipt; polling never restarts the API check',async()=>{
  const f=await fixture();let resolve!:(v:any)=>void,calls=0;f.host.check=async()=>{calls++;return new Promise(r=>{resolve=r;});};const request={operation:'check-start',accountId:f.account.id,requestId:rid()};
  const admitted=await f.ops.start(request);expect(admitted.state).toBe('waiting');expect(admitted.provider).toBe('github');expect(f.ops.status(request.requestId).state).toBe('waiting');expect((await f.ops.start(request)).state).toBe('waiting');expect(calls).toBe(1);
  await expect(f.ops.start({...request,requestId:rid()})).rejects.toThrow();resolve({...f.account,state:'ready'});await Bun.sleep(5);expect(f.ops.status(request.requestId).state).toBe('completed');expect(calls).toBe(1);
  const receipt=readFileSync(join(f.store.root,'connection-operation-'+request.requestId+'.json'),'utf8');expect(receipt).not.toContain('ghp_');
});
test('restarting while awaiting approval reports interruption and never replays an unknown outcome',async()=>{
  const f=await fixture();let resolve!:(v:any)=>void;f.host.check=()=>new Promise(r=>{resolve=r;});const request={operation:'check-start',accountId:f.account.id,requestId:rid()};await f.ops.start(request);
  const resumed=new PlatformCliOperations(f.host);expect(resumed.status(request.requestId).state).toBe('interrupted');expect(resumed.status(request.requestId).provider).toBe('github');expect((await resumed.start(request)).state).toBe('interrupted');resolve(f.account);await Bun.sleep(5);
});
test('request id binds the account and purpose; agents cannot enter credential or interactive operations',async()=>{
  const f=await fixture(),request={operation:'check-start',accountId:f.account.id,requestId:rid()};await f.ops.start(request);await Bun.sleep(5);await expect(f.ops.start({...request,accountId:'different'})).rejects.toThrow();
  for(const operation of ['check-start','connect-native-start','connection-status'])expect(()=>validatePlatformCliRequest({operation,requestId:rid()},true)).toThrow();
});
test('a Workspace project check resumes only the same project and reports the specific failure',async()=>{
  const f=await fixture();
  const account=await f.store.create('google-workspace','Workspace',JSON.stringify({
    type:'authorized_user',client_id:'test',client_secret:'test',refresh_token:'test',
  }),rid());
  const request={operation:'check-start',targetId:'workspace-project',accountId:account.id,requestId:rid()};
  let finish!:(error:Error)=>void;
  let calls=0;
  f.host.checkGoogleProject=async(targetId,accountId)=>{
    expect([targetId,accountId]).toEqual([request.targetId,request.accountId]);
    calls++;
    return new Promise<void>((_,reject)=>{finish=reject;});
  };
  expect(await f.ops.start(request)).toMatchObject({state:'waiting',provider:'google-workspace',projectDriveCheck:true});
  expect(await f.ops.start(request)).toMatchObject({state:'waiting',projectDriveCheck:true});
  await expect(f.ops.start({...request,targetId:'different-project'})).rejects.toThrow();
  finish(new PlatformCliError('프로젝트 폴더에 접근할 수 없습니다.'));
  await Bun.sleep(5);
  expect(f.ops.status(request.requestId)).toMatchObject({state:'failed',projectDriveCheck:true,message:'프로젝트 폴더에 접근할 수 없습니다.'});
  expect(calls).toBe(1);
});

test('service receipts bind the exact service and project, show no resource IDs and survive restarting',async()=>{
  const f=await fixture(),account=await f.store.create('google-workspace','Office',JSON.stringify({type:'authorized_user',client_id:'qa',client_secret:'qa',refresh_token:'qa'}),rid());
  let calls=0;
  f.host.checkGoogleProject=async(target,id,service)=>{expect([target,id,service]).toEqual(['qa-project',account.id,'Forms']);calls++;};
  const request={operation:'check-start',targetId:'qa-project',accountId:account.id,requestId:rid(),googleService:'Forms'};
  expect(validatePlatformCliRequest(request)).toEqual(request);
  expect(()=>validatePlatformCliRequest(request,true)).toThrow();
  expect(()=>validatePlatformCliRequest({...request,googleService:'unknown'})).toThrow();
  expect(()=>validatePlatformCliRequest({...request,targetId:undefined})).toThrow();
  expect(await f.ops.start(request)).toMatchObject({googleService:'Forms'});
  await Bun.sleep(5);
  await expect(f.ops.start({...request,googleService:'Gmail'})).rejects.toThrow('같은 요청 ID');
  const resumed=new PlatformCliOperations(f.host);
  expect(await resumed.start(request)).toMatchObject({state:'completed',googleService:'Forms'});
  expect(calls).toBe(1);
  expect(Object.keys(resumed.status(request.requestId)).sort()).toEqual(['googleService','checkedAccountId','checkedProjectId','id','label','provider','startedAt','state'].sort());
});

test('only the selected Google service can offer read-access recovery on the original check receipt',async()=>{
  const f=await fixture();
  const account=await f.store.create('google-workspace','Workspace',JSON.stringify({
    type:'authorized_user',client_id:'fixture',client_secret:'fixture',refresh_token:'fixture',
  }),rid());
  const raw=(reason:string)=>JSON.stringify({error:{message:'private upstream error',details:[{reason}]}});
  for(const [affected,reason,recover] of [
    ['Gmail','ACCESS_TOKEN_SCOPE_INSUFFICIENT','gmail'],
    ['Forms','ACCESS_TOKEN_SCOPE_INSUFFICIENT',undefined],
    ['Gmail','SERVICE_DISABLED',undefined],
  ] as const){
    const requestId=rid();
    f.host.checkGoogleProject=async()=>{throw projectReadFailure(affected,raw(reason));};
    await f.ops.start({operation:'check-start',targetId:'workspace-project',accountId:account.id,requestId,googleService:'Gmail'});
    const receipt=new PlatformCliOperations(f.host).status(requestId);
    expect(receipt).toMatchObject({state:'failed',checkedProjectId:'workspace-project',checkedAccountId:account.id,googleService:'Gmail'});
    expect(receipt.missingGoogleReadService).toBe(recover);
    expect(receipt.message).not.toContain('private upstream error');
  }
  const add={operation:'login-add-start',provider:'google-workspace',email:'known@example.test',requestId:rid(),googleReadServices:['gmail']};
  expect(validatePlatformCliRequest(add)).toEqual(add);
  expect(()=>validatePlatformCliRequest(add,true)).toThrow();
  expect(()=>validatePlatformCliRequest({...add,provider:'github',googleReadServices:undefined})).toThrow();
});


test('a Workspace Keychain refusal explains how to retry and preserves the binding', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atz-keychain-refusal-'));
  dirs.push(dir);
  const values = new Map<string, string>();
  let readable = true;
  let calls = 0;
  const store = new PlatformCliStore(dir, {
    async get(id) {
      if (!readable) throw new Error('private fixture error');
      return values.get(id) ?? null;
    },
    async set(id, value) { values.set(id, value); },
  });
  const host = new PlatformCliHost({
    store,
    executable: () => '/fixture/gws',
    resolveProject: async id => ({ id, cwd: dir, label: id }),
    run: async () => {
      calls++;
      return { code: 0, stdout: '{"user":{"emailAddress":"workspace@example.test"}}', stderr: '' };
    },
  });
  const account = await store.create('google-workspace', 'Workspace', JSON.stringify({
    type: 'authorized_user', client_id: 'test', client_secret: 'test', refresh_token: 'test',
  }), rid());
  const ready = await store.checked(account, 'workspace@example.test', rid());
  const targetId = 'workspace-project';
  await host.bind(targetId, 'google-workspace', { accountId: ready.id, scope: '', resourceId: '' }, rid());
  const operations = new PlatformCliOperations(host);
  readable = false;
  for (const extra of [{}, { targetId, googleService: 'Gmail' }]) {
    const requestId = rid();
    await operations.start({ operation: 'check-start', accountId: ready.id, requestId, ...extra });
    const deadline = Date.now() + 2_000;
    while (operations.busy() && Date.now() < deadline) await Bun.sleep(5);
    const result = operations.status(requestId);
    expect(result.state).toBe('failed');
    expect(result.message).toContain(process.platform === 'darwin' ? '오른쪽 「허용」' : '자격 증명 저장소');
    expect(result.message).not.toContain('private fixture error');
  }
  expect(calls).toBe(0);
  expect(store.account(ready.id).state).toBe('ready');
  expect(store.binding(targetId, 'google-workspace')?.accountId).toBe(ready.id);
  expect(values.size).toBe(1);
});
