import {afterEach,expect,test} from 'bun:test';
import {createHash} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resolveSystemPython} from '../src/pythonExecutable';
import {parseTesterRequest,type TesterFreshSetSummary} from '../src/testerAgentContract';
import {TesterAgentHost} from '../src/testerAgentHost';
import {TESTER_MCP_TOOLS,testerMcpAction} from '../src/testerAgentMcp';
import {freshSetPreflightMessage} from '../src/testerFreshSet';
import {readProjectTesterSets} from '../src/testerSetsReader';

const dir='.agentstoz/maintainer/fresh-set';
const configPath='.agentstoz/fresh-set.json';
const summaryPath=dir+'/summary.json';
const portId='registered-project';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const roots:string[]=[],hosts:TesterAgentHost[]=[];
afterEach(async()=>{
  for(const host of hosts.splice(0)){await host.shutdown();host.store.close();}
  for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});
});

function config(){
  const subject=(token:string)=>({
    artifact:'build/synthetic-subject-'+token,model:'synthetic-model',
    promptSha256:token.repeat(64),settingsSha256:token.repeat(64),sha256:token.repeat(64),toolsSha256:token.repeat(64),
  });
  return {
    schemaVersion:1,campaignId:'candidate-pilot',regressionProfile:'quick',requiredPasses:2,
    budget:{maxAttempts:6,maxSeconds:120,maxCostMicros:600,attemptSeconds:10,attemptCostMicros:100},
    candidate:subject('a'),baseline:subject('b'),
    evaluator:{executable:'/private/synthetic-evaluator-path',sha256:'c'.repeat(64)},
    catalog:{path:'/private/synthetic-catalog-path',sha256:'d'.repeat(64)},
    metrics:[{id:'synthetic-score',goal:'min',threshold:90,maxRegression:5}],
  };
}

function fixture(runnerText:string='',runnerPath?:string){
  const root=mkdtempSync(join(tmpdir(),'atz-fresh-host-test-'));roots.push(root);
  mkdirSync(join(root,dir),{recursive:true});
  const save=(path:string,value:unknown)=>writeFileSync(join(root,path),JSON.stringify(value));
  const setup=config();
  save('.agentstoz/maintainer.json',{schemaVersion:1,profiles:{quick:['fixed-regression']},checks:[{id:'fixed-regression',argv:['synthetic-command']}]});
  save(configPath,setup);
  const revision=digest(readFileSync(join(root,configPath),'utf8'));
  const {artifact:_candidatePath,...candidate}=setup.candidate;
  const {artifact:_baselinePath,...baseline}=setup.baseline;
  const summary:TesterFreshSetSummary={
    schemaVersion:1,campaignId:setup.campaignId,configurationSha256:revision,state:'passed',reason:null,
    candidateSha256:digest(JSON.stringify(candidate)),baselineSha256:digest(JSON.stringify(baseline)),
    requiredPasses:2,streak:2,attempts:3,passed:3,failed:0,blocked:0,interrupted:0,reservedCostMicros:300,
    maxCostMicros:600,maxAttempts:6,finishedAt:'2026-11-15T04:55:00.000Z',
  };
  const runner=runnerPath??join(root,'fixture-runner.py');
  if(runnerText)writeFileSync(runner,runnerText);
  let acquisitions=0,releases=0,pythonCalls=0;
  const host=new TesterAgentHost({
    directory:join(root,'host'),runner,python:()=>{pythonCalls++;return resolveSystemPython();},
    resolveSets:async target=>target.portId===portId&&(!target.workspaceTargetId||target.workspaceTargetId===portId)
      ?{root,label:'Registered project',targets:[]}:null,
    resolve:async()=>({root,label:'Fixture project',targets:[]}),
    lease:async()=>{acquisitions++;return {release:()=>{releases++;}};},
  });
  hosts.push(host);
  const start=(newRevision=revision)=>host.perform({operation:'fresh-set-start',portId,revision:newRevision},undefined,'desktop');
  const read=()=>readProjectTesterSets(root,(value,limit)=>String(value).slice(0,limit));
  const status=async()=>(await host.perform({operation:'sets',portId})).sets!.freshSetValidation!;
  return {root,save,setup,summary,revision,host,start,read,status,counts:()=>({acquisitions,releases,pythonCalls})};
}

const runnerPrelude=String.raw`import json, os, signal, sys, time
from pathlib import Path
args = sys.argv[1:]
assert args[:3] == ["fresh-set", "run", "--root"] and args[4] == "--revision" and args[-1] == "--json"
root = Path(args[3])
assert len(args[5]) == 64 and os.environ.get("AGENTSTOZ_TESTER_PARENT_PID")
(root / "actual-runner-args.json").write_text(json.dumps(args))
`;

async function waitUntil(callback:()=>boolean|Promise<boolean>){
  for(let attempt=0;attempt<150;attempt++){
    if(await callback())return;
    await Bun.sleep(20);
  }
  throw Error('Owned fresh-set runner did not settle');
}

test('fresh set metadata is bounded, revision-scoped, and exposes only a verified aggregate',async()=>{
  const f=fixture();
  f.save(summaryPath,f.summary);
  const fresh=(await f.status());
  expect(fresh).toEqual({state:'configured',campaignId:f.setup.campaignId,requiredPasses:2,revision:f.revision,last:f.summary});
  expect(f.counts()).toEqual({acquisitions:0,releases:0,pythonCalls:0});
  const serialized=JSON.stringify(await f.read());
  for(const privateText of ['/private/',f.setup.candidate.artifact,f.setup.baseline.artifact,'synthetic-score','synthetic-model','synthetic-command']){
    expect(serialized).not.toContain(privateText);
  }
  for(const patch of [
    {candidateSha256:'9'.repeat(64)},
    {failed:1},
    {passed:2,attempts:2},
    {reason:'malicious-slug'},
    {state:'running'},
    {output:'must-not-leak'},
  ]){
    f.save(summaryPath,{...f.summary,...patch});
    expect((await f.status()).last).toBeNull();
    expect((await f.status()).problem).toBe('새 세트 검증 결과 형식을 확인하세요.');
  }
  f.save(summaryPath,{...f.summary,configurationSha256:'f'.repeat(64)});
  expect((await f.status()).last).toBeNull();
  expect((await f.status()).problem).toBeUndefined();
  f.save(configPath,{...f.setup,regressionProfile:'missing'});
  expect((await f.status()).state).toBe('invalid');
  rmSync(join(f.root,configPath));
  expect((await f.status()).state).toBe('none');
  symlinkSync(join(f.root,summaryPath),join(f.root,configPath));
  expect((await f.status()).state).toBe('invalid');
});

test.skipIf(process.platform==='win32')('a fresh set starts one exact bundled runner under lease and publishes no subprocess output',async()=>{
  const f=fixture(runnerPrelude+'\n'+String.raw`
import threading
timed = threading.Event()
timed.wait(.25)
(root / ".agentstoz/maintainer/fresh-set/summary.json").write_text((root / "staged-summary.json").read_text())
print("private-broker-subprocess-output")
print("private-broker-subprocess-error", file=sys.stderr)
`);
  f.save('staged-summary.json',f.summary);
  await expect(f.start('f'.repeat(64))).rejects.toMatchObject({code:'TESTER_CONFIG_CHANGED'});
  expect(existsSync(join(f.root,'actual-runner-args.json'))).toBe(false);
  const response=await f.start();
  expect(response.sets?.freshSetValidation?.job?.state).toBe('running');
  await expect(f.start()).rejects.toMatchObject({code:'TESTER_FRESH_SET_RUNNING'});
  await waitUntil(()=>f.counts().releases===2);
  const done=await f.status();
  expect(done.job?.state).toBe('passed');
  expect(done.last).toEqual(f.summary);
  expect(JSON.stringify(done)).not.toContain('private-broker-subprocess');
  expect(JSON.parse(readFileSync(join(f.root,'actual-runner-args.json'),'utf8'))).toEqual(
    ['fresh-set','run','--root',realpathSync(f.root),'--revision',f.revision,'--json'],
  );
});

test.skipIf(process.platform==='win32')('cancellation stays with the exact live application job',async()=>{
  const f=fixture(runnerPrelude+'\n'+String.raw`
def interrupted(*args):
    (root / "interrupted").touch()
    sys.exit(130)
signal.signal(signal.SIGINT, interrupted)
(root / "cancel-ready").touch()
time.sleep(10)
`);
  const job=(await f.start()).sets!.freshSetValidation!.job!;
  await waitUntil(()=>existsSync(join(f.root,'cancel-ready')));
  const cancel=(jobId:string)=>f.host.perform({operation:'fresh-set-cancel',jobId,portId},undefined,'desktop');
  await expect(cancel('8875de37-3bd9-49b5-b33d-ed70ca50ce17')).rejects.toMatchObject({code:'TESTER_FRESH_SET_JOB_CHANGED'});
  await cancel(job.id);
  await waitUntil(()=>f.counts().releases===1);
  expect(existsSync(join(f.root,'interrupted'))).toBe(true);
  expect((await f.status()).job?.state).toBe('interrupted');
  await expect(cancel(job.id)).rejects.toMatchObject({code:'TESTER_FRESH_SET_JOB_CHANGED'});
});

test.skipIf(process.platform==='win32')('the desktop host completes the real Python protocol against an offline synthetic broker',async()=>{
  const runner=join(import.meta.dir,'../scripts/agentstoz-maintainer.py');
  const f=fixture('',runner),python=resolveSystemPython();
  expect(python).not.toBeNull();
  const privateRoot=realpathSync(mkdtempSync(join(tmpdir(),'atz-fresh-external-')));
  roots.push(privateRoot);
  const executable=join(privateRoot,'broker'),catalog=join(privateRoot,'catalog.json');
  const body='#!'+python+'\n'+String.raw`import json, sys
request = json.load(sys.stdin)
binding = request["binding"]
assert request["operation"] == "evaluate"
arm = {"sampleCount": binding["sampleCount"], "metrics": {"synthetic-score": 100},
       "criticalErrors": 0, "noInputFalseActivations": 0}
print(json.dumps({"schemaVersion": 1, "state": "completed", "binding": binding, "costMicros": 1, "elapsedSeconds": 0.01,
                  "baseline": arm, "candidate": arm, "namespaceReservation": True, "capsEnforced": True}))
print("private-broker-stderr", file=sys.stderr)
`;
  writeFileSync(executable,body,{mode:0o700});
  chmodSync(executable,0o700);
  const sample=(id:string,kind:string)=>({id,kind,sha256:digest('set-'+id),sampleCount:1,
    groups:[digest('group-'+id)],sampleDigests:[digest('sample-'+id)]});
  const privateCatalog=JSON.stringify({schemaVersion:1,namespace:'synthetic-fixture',excluded:{groups:[],sampleDigests:[]},
    sets:[sample('q1','qualification'),sample('q2','qualification'),sample('h1','holdout')]});
  writeFileSync(catalog,privateCatalog);
  f.save('.agentstoz/maintainer.json',{schemaVersion:1,profiles:{quick:['fixed-regression']},
    checks:[{id:'fixed-regression',argv:[python,'-c','print("private-regression-stdout")']}]});
  rmSync(join(f.root,dir),{recursive:true});
  mkdirSync(join(f.root,'build'));
  for(const side of ['candidate','baseline'] as const){
    writeFileSync(join(f.root,f.setup[side].artifact),side);
    f.setup[side].sha256=digest(side);
  }
  f.setup.evaluator={executable,sha256:digest(body)};
  f.setup.catalog={path:catalog,sha256:digest(privateCatalog)};
  f.save(configPath,f.setup);
  const current=await f.status();
  expect(current).toMatchObject({state:'configured',last:null});

  rmSync(executable);
  await f.start(current.revision);
  await waitUntil(()=>f.counts().releases===1);
  const blocked=await f.status();
  expect(blocked.job).toMatchObject({state:'blocked',message:'평가 도구를 실행할 수 없거나 지정한 버전과 다릅니다. 도구와 해시를 확인하세요.'});
  expect(blocked.last).toBeNull();
  expect(JSON.stringify(blocked)).not.toContain(privateRoot);

  writeFileSync(executable,body,{mode:0o700});
  await f.start(current.revision);
  await waitUntil(()=>f.counts().releases===2);
  const done=await f.status();
  expect({state:done.job?.state,reason:done.last?.reason??null,problem:done.problem??null,
    failure:done.job?.state==='passed'?null:done.job?.message}).toEqual({state:'passed',reason:null,problem:null,failure:null});
  expect(done.last).toMatchObject({state:'passed',streak:2,passed:3,attempts:3,blocked:0});
  expect(JSON.stringify(done)).not.toMatch(/private-regression|private-broker|sample-q|group-q|atz-fresh-external/);
},10_000);

test('preflight receipts accept only known blocked codes and no extra public fields',()=>{
  const valid={state:'blocked',reason:'input-pin-unavailable'};
  expect(freshSetPreflightMessage(JSON.stringify(valid))).toContain('파일 위치와 접근 권한');
  for(const change of [
    {...valid,secret:'raw-sensitive-output'},
    {...valid,reason:'arbitrary-code'},
    {...valid,reason:'__proto__'},
    {...valid,state:'passed'},
  ])expect(freshSetPreflightMessage(JSON.stringify(change))).toBeUndefined();
});

test.skipIf(process.platform==='win32')('oversized output cannot smuggle a preflight message',async()=>{
  const f=fixture(runnerPrelude+'\n'+String.raw`
sys.stdout.write(" " * 17000)
print(json.dumps({"state": "blocked", "reason": "evaluator-pin-changed"}))
sys.exit(2)
`);
  await f.start();
  await waitUntil(()=>f.counts().releases===1);
  expect((await f.status()).job).toMatchObject({state:'blocked',message:'새 세트 검증 결과를 확인하세요.'});
});

test.skipIf(process.platform==='win32')('a preflight message cannot replace a validated terminal summary',async()=>{
  const f=fixture(runnerPrelude+'\n'+String.raw`
print(json.dumps({"state": "blocked", "reason": "evaluator-pin-changed"}))
sys.exit(2)
`);
  const summary:TesterFreshSetSummary={...f.summary,state:'blocked',reason:'budget-exhausted'};
  f.save(summaryPath,summary);
  await f.start();
  await waitUntil(()=>f.counts().releases===1);
  const status=await f.status();
  expect(status.last).toEqual(summary);
  expect(status.job).toMatchObject({state:'blocked',message:'새 세트 검증 결과를 확인하세요.'});
});

test('fresh start and cancel are closed, explicit desktop operations outside generic MCP and mobile execution',async()=>{
  const f=fixture();
  const input={operation:'fresh-set-start',portId,revision:f.revision} as const;
  expect(parseTesterRequest(input)).toEqual(input);
  for(const extra of [{revision:undefined},{cwd:'/wrong'},{workspaceTargetId:'worktree-other'},{profileId:'quick'}]){
    expect(()=>parseTesterRequest({...input,...extra})).toThrow();
  }
  expect(testerMcpAction('agentstoz_use_start_tester',{portId,operation:'fresh-set-start',profileId:'quick',
    revision:f.revision,requestId:'test_0123456789000_8875de37-3bd9-49b5-b33d-ed70ca50ce17'},'ops')?.tester).toMatchObject({operation:'start'});
  expect(TESTER_MCP_TOOLS.some(tool=>tool.name.includes('fresh_set'))).toBe(false);
  await expect(f.host.perform(input)).rejects.toMatchObject({code:'TESTER_FRESH_SET_DESKTOP_ONLY'});
  await expect(f.host.perform(input,{owner:'mobile',authorize:async()=>{},executionAllowed:()=>true},'desktop'))
    .rejects.toMatchObject({code:'TESTER_FRESH_SET_DESKTOP_ONLY'});
  expect(f.counts()).toEqual({acquisitions:0,releases:0,pythonCalls:0});
});
