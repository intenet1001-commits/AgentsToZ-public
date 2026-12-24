import {appendFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,test} from 'bun:test';
import {createClaudeDesktopTurnBinder} from '../src/computerUseEffortClaudeTurn';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {computerUseEffortMcpRequest} from '../src/computerUseEffortMcp';
import type {BindCodexDesktopTurn} from '../src/computerUseEffortCodexTurn';

// Orca's structured Claude chats run Claude Code through its SDK: rows tagged "entrypoint":"orca", the person's request a
// `user` row with turnOrigin:"sdk", tool results `user` rows with toolUseResult (shapes measured on this Mac, 2026-12-01).
const title='Orca 대화';
const chosen={model:'Sonnet 5.5',modelId:'claude-sonnet-5-5',effort:'high' as const};
const base=(sessionId:string,entrypoint='orca')=>({sessionId,entrypoint,isSidechain:false,timestamp:'2026-12-01T02:00:00Z'});
const assistant=(sessionId:string,model:string,effort:string,entrypoint='orca')=>({...base(sessionId,entrypoint),type:'assistant',uuid:crypto.randomUUID(),
  madeBy:'model',message:{model},perTurnEffort:effort,effort});
const request=(sessionId:string)=>({...base(sessionId),type:'user',uuid:crypto.randomUUID(),turnOrigin:'sdk',userType:'external',promptId:'p',message:{content:'다음 요청'}});
const toolResult=(sessionId:string)=>({...base(sessionId),type:'user',uuid:crypto.randomUUID(),userType:'external',toolUseResult:{},message:{content:[{type:'tool_result'}]}});
const encode=(...rows:object[])=>rows.map(row=>JSON.stringify(row)+'\n').join('');

test('reads the model and per-turn effort of the next request in an Orca Claude chat transcript',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-orca-turn-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl');
  try {
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-opus-5-5','medium')));
    const bind=createClaudeDesktopTurnBinder(()=>[path],'orca');
    // The Claude desktop app's binder never takes an Orca transcript, and the reverse.
    expect(await createClaudeDesktopTurnBinder(()=>[path])(title,chosen)).toBe('target-unconfirmed');
    const binding=await bind(title,chosen);
    if(typeof binding==='string')throw Error(binding);
    expect(binding.starting).toMatchObject({model:'claude-opus-5-5',effort:'medium'});
    const next=binding.mark()!;
    // A tool result is not the person's next request; nor is a meta row.
    appendFileSync(path,encode(toolResult(id),{...request(id),isMeta:true},assistant(id,'claude-opus-5-5','medium')));
    expect(next()).toEqual({state:'awaiting-next-request'});
    appendFileSync(path,encode(request(id),toolResult(id),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toMatchObject({state:'observed',source:'claude-orca-transcript',matches:true,
      previous:{model:'claude-opus-5-5',effort:'medium'},next:{model:'claude-sonnet-5-5',effort:'high'}});
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('a Claude desktop transcript with the same title is not an Orca chat, and two Orca chats with one title bind neither',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-orca-turn-'));
  try {
    const desktop=crypto.randomUUID(),desktopPath=join(directory,desktop+'.jsonl');
    writeFileSync(desktopPath,encode({type:'custom-title',customTitle:title,sessionId:desktop},assistant(desktop,'claude-opus-5-5','high','claude-desktop')));
    expect(await createClaudeDesktopTurnBinder(()=>[desktopPath],'orca')(title,chosen)).toBe('target-unconfirmed');
    const a=crypto.randomUUID(),b=crypto.randomUUID(),pa=join(directory,a+'.jsonl'),pb=join(directory,b+'.jsonl');
    writeFileSync(pa,encode({type:'custom-title',customTitle:title,sessionId:a},assistant(a,'claude-opus-5-5','high')));
    writeFileSync(pb,encode({type:'custom-title',customTitle:title,sessionId:b},assistant(b,'claude-opus-5-5','high')));
    expect(await createClaudeDesktopTurnBinder(()=>[pa,pb],'orca')(title,chosen)).toBe('target-unconfirmed');
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('status names Orca runtime proof only when its binder is attached',async()=>{
  const call=async()=>({success:true});
  const orcaRuntime=async(host:ComputerUseEffort)=>(await host.agent('caller',{operation:'effort-status'},call)).selectionSupport
    .find((entry:{bundleId:string})=>entry.bundleId==='com.stablyai.orca')?.runtime;
  expect(await orcaRuntime(new ComputerUseEffort(()=>1,true))).toBe('unavailable');
  const bind:BindCodexDesktopTurn=async()=>'target-unconfirmed';
  expect(await orcaRuntime(new ComputerUseEffort(()=>1,true,undefined,undefined,undefined,bind))).toBe('claude-orca-transcript');
});

test('an Orca Claude chat selection reports the next request read from its transcript',async()=>{
  const bundleId='com.stablyai.orca',oldModel='Opus 5.5',model='Sonnet 5.5',modelId='claude-sonnet-5-5',provider='anthropic';
  const before={turnId:'before',model:'claude-opus-5-5',effort:'medium',observedAt:999999};
  const after={turnId:'after',model:modelId,effort:'high',observedAt:1000001};
  let bound=0;
  const bind:BindCodexDesktopTurn=async(conversation,requested)=>{
    bound++;expect(conversation).toBe(title);expect(requested).toMatchObject({modelId,effort:'high'});
    return {starting:before,mark:()=>()=>({state:'observed',source:'claude-orca-transcript',matches:true,previous:before,next:after})};
  };
  const host=new ComputerUseEffort(()=>1000000,true,undefined,undefined,undefined,bind);
  // Orca 「변형 A」 (2026-12-05): a structured chat's pickers are pressed only behind the scope fence.
  host.setScopeFence({take:()=>({takenAt:0,globals:{}})});
  let seq=0,current=oldModel,level='medium',open=false;
  const call=async(body:any)=>{
    if(body.operation==='scope-status')return {success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'application',application:{bundleId}},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,observationId:'external_'+(++seq),observation:{foreground:{bundleId}},image:{data:'AAAA'}};
    if(body.operation==='scope-click'){open=body.x===10;if(!open){current=model;level='high';}return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
    throw Error('Unexpected native input');
  };
  const invoke=(args:any):Promise<any>=>host.agent('caller',args,call);
  const taskId='orca_pair';
  let seen=await invoke(computerUseEffortMcpRequest({operation:'boundary',requestId:taskId,phase:'implementation',context:'구현',bundleId,conversation:title,
    selection:{model,modelId,effort:'high',provider}}));
  const report=(finish=false)=>invoke({operation:'effort-report',taskId,conversation:title,observationId:seen.observationId,
    model:current,effort:level,provider,composerEmpty:true,pickerOpen:open,finish,chatKind:'structured'});
  const click=(x:number,selectionAction:string,option?:object)=>invoke({operation:'effort-action',taskId,selectionAction,
    ...(option?{option}:{}),action:{operation:'click',requestId:'external_click_'+seq,observationId:seen.observationId,
      displayId:'display_fixture',x,y:10,button:'left',clickCount:1}});
  await report();
  await click(10,'open-picker');
  seen=await invoke({operation:'effort-observe',taskId});await report();
  await click(20,'select-pair',{model,effort:'High',scope:'conversation',provider});
  seen=await invoke({operation:'effort-observe',taskId});
  expect((await report(true)).conversationContext).toMatchObject({previousModel:oldModel,model,effort:'high',appliesFrom:'next-request',
    runtime:{state:'observed',source:'claude-orca-transcript',matches:true}});
  expect(bound).toBe(1);
});

// 「다음 턴 증거」 (design §13.3): the Orca session record (a copy of agent-session-domain.db) and a restart after the click
// (`ps` start time and arguments) are reported beside the transcript's next turn. Fixtures only — never the real Orca data.
import {Database} from 'bun:sqlite';
import {statSync} from 'node:fs';
import {orcaNextTurnEvidence,orcaProviderRestart,readOrcaProviderPs,readOrcaSessionOptions,readOrcaTitledClaudeSessions,ORCA_SESSION_DOMAIN_DB} from '../src/orcaNextTurnEvidence';

function domainFixture(directory:string,records:{sessionId:string;claude:string;options?:Record<string,string>}[]){
  const db=new Database(join(directory,ORCA_SESSION_DOMAIN_DB),{create:true});
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec('CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL)');
  const insert=db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)');
  for(const r of records)insert.run(r.sessionId,JSON.stringify({schemaVersion:1,sessionId:r.sessionId,provider:'claude',conversationName:'비밀이 아닌 이름',
    providerHandleChain:[{handle:{sessionId:crypto.randomUUID()}},{handle:{sessionId:r.claude}}],permissionMode:'full-access',...(r.options?{options:r.options}:{})}));
  return db; // left open: its WAL stays beside the database, as with a running Orca
}
const lstartOf=(at:number)=>{const d=new Date(at),pad=(n:number)=>String(n).padStart(2,'0');
  return `${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getDay()]} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]} ${String(d.getDate()).padStart(2,' ')} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${d.getFullYear()}`;};
const providerLine=(at:number,claude:string,model:string,effort:string)=>
  `${lstartOf(at)} /Applications/Orca.app/Contents/Resources/bin/orca-provider-exec --token x -- /Users/me/.local/bin/claude --output-format stream-json --effort=${effort} --model=${model} --resume=${claude} --setting-sources=user,project,local`;

test('the Orca session record is read from a copy, found by the Claude session, and only its model and effort leave',()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-orca-domain-'));
  const claude=crypto.randomUUID(),other=crypto.randomUUID();
  const db=domainFixture(directory,[{sessionId:crypto.randomUUID(),claude,options:{model:'claude-sonnet-5-5',effort:'high',secret:'x'}},
    {sessionId:crypto.randomUUID(),claude:other,options:{model:'opus',effort:'max'}}]);
  try{
    const files=[ORCA_SESSION_DOMAIN_DB,ORCA_SESSION_DOMAIN_DB+'-wal',ORCA_SESSION_DOMAIN_DB+'-shm'].map(name=>join(directory,name));
    const stamps=()=>files.map(file=>{const s=statSync(file);return [s.ino,s.size,s.mtimeMs];});
    const before=stamps();
    expect(readOrcaSessionOptions(directory,claude)).toEqual({state:'ok',options:{model:'claude-sonnet-5-5',effort:'high'}});
    expect(stamps()).toEqual(before);
    // A Claude session no record names, a malformed id and a missing database.
    expect(readOrcaSessionOptions(directory,crypto.randomUUID())).toEqual({state:'ok',options:null});
    expect(readOrcaSessionOptions(directory,"x' OR 1=1 --")).toEqual({state:'ok',options:null});
    expect(readOrcaSessionOptions(join(directory,'none'),claude)).toEqual({state:'missing'});
    // Two records for one Claude session are not guessed between.
    db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(crypto.randomUUID(),
      JSON.stringify({provider:'claude',providerHandleChain:[{handle:{sessionId:claude}}],options:{effort:'low'}}));
    expect(readOrcaSessionOptions(directory,claude)).toEqual({state:'ok',options:null});
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});

test('a restart is evidence only when its provider started after the click, in a later second',()=>{
  const claude=crypto.randomUUID(),click=Date.parse('2026-12-05T09:39:20.400Z');
  const ps=[
    providerLine(click-60_000,claude,'claude-opus-5-5','max'),                 // before the click: old values
    providerLine(click,claude,'claude-opus-5-5','medium'),                     // the click's own second: not used
    providerLine(click+5_000,crypto.randomUUID(),'claude-opus-5-5','low'),     // another chat
    `${lstartOf(click+6_000)} /usr/bin/grep orca-provider-exec --resume=${claude}`,
  ].join('\n');
  expect(orcaProviderRestart(ps,claude,click)).toBeNull();
  const restarted=ps+'\n'+providerLine(click+9_000,claude,'claude-sonnet-5-5','high');
  expect(orcaProviderRestart(restarted,claude,click)).toEqual({startedAt:Math.floor((click+9_000)/1000)*1000,model:'claude-sonnet-5-5',effort:'high'});
});

// Review E-5: `ps` prints `lstart` in its locale, and a Korean or German date matches no row. The listing is taken in C.
test('the restart listing runs ps in the C locale whatever the host locale is',()=>{
  const seen:{command:string[];env:Record<string,string|undefined>}[]=[];
  const claude=crypto.randomUUID(),click=Date.parse('2026-12-05T09:39:20.400Z');
  const listing=providerLine(click+9_000,claude,'claude-sonnet-5-5','high');
  const korean={HOME:'/Users/me',LANG:'ko_KR.UTF-8',LC_ALL:'ko_KR.UTF-8',LC_TIME:'ko_KR.UTF-8'};
  const out=readOrcaProviderPs((command,options)=>{seen.push({command,env:options.env});return {exitCode:0,stdout:listing};},korean);
  expect(seen).toEqual([{command:['/bin/ps','-axww','-o','lstart=,args='],env:{HOME:'/Users/me',LANG:'C',LC_ALL:'C',LC_TIME:'C'}}]);
  expect(orcaProviderRestart(out!,claude,click)).toMatchObject({model:'claude-sonnet-5-5',effort:'high'});
  expect(readOrcaProviderPs(()=>({exitCode:1,stdout:''}),korean)).toBeNull();
});

test.skipIf(process.platform!=='darwin')('on this Mac a Korean host locale still gives ps rows the restart reader can parse',()=>{
  // Read-only: the real /bin/ps lists processes; nothing is started or changed.
  const out=readOrcaProviderPs(undefined,{...process.env,LANG:'ko_KR.UTF-8',LC_ALL:'ko_KR.UTF-8'});
  const first=out?.split('\n').find(line=>line.trim())??'';
  expect(first.trim()).toMatch(/^\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4} /);
});

test('the readback reports the record and a later restart as they are, and says which source disagrees',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-orca-turn-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl');
  const db=domainFixture(directory,[{sessionId:crypto.randomUUID(),claude:id,options:{model:'claude-sonnet-5-5',effort:'high'}}]);
  try{
    const click=Date.parse('2026-12-05T09:39:20.400Z');let ps='';
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-opus-5-5','medium')));
    const bind=createClaudeDesktopTurnBinder(()=>[path],'orca',{now:()=>click,evidence:(sessionId,since)=>orcaNextTurnEvidence({dataDir:directory,ps:()=>ps},sessionId,since)});
    // Agreeing sources; a restart from before the click is not used.
    ps=providerLine(click-60_000,id,'claude-opus-5-5','max');
    let binding=await bind(title,chosen);if(typeof binding==='string')throw Error(binding);
    let next=binding.mark()!;
    appendFileSync(path,encode(request(id),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toMatchObject({state:'observed',matches:true,evidence:{record:{model:'claude-sonnet-5-5',effort:'high'}}});
    expect((next() as any).evidence.restart).toBeUndefined();
    expect((next() as any).mismatch).toBeUndefined();
    // A restart after the click with another effort: reported as it is, and the readback no longer matches.
    binding=await bind(title,chosen);if(typeof binding==='string')throw Error(binding);
    next=binding.mark()!;
    ps=providerLine(click+9_000,id,'claude-sonnet-5-5','max');
    appendFileSync(path,encode(request(id),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toMatchObject({state:'observed',matches:false,mismatch:['restart'],
      evidence:{record:{effort:'high'},restart:{model:'claude-sonnet-5-5',effort:'max'}},next:{model:'claude-sonnet-5-5',effort:'high'}});
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});

test('without a next turn there is no evidence to add: unavailable stays unavailable and nothing else is read',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-orca-turn-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl');
  try{
    let reads=0;
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-opus-5-5','medium')));
    const bind=createClaudeDesktopTurnBinder(()=>[path],'orca',{evidence:()=>{reads++;return {record:{effort:'high'}};}});
    const binding=await bind(title,chosen);if(typeof binding==='string')throw Error(binding);
    const next=binding.mark()!;
    expect(next()).toEqual({state:'awaiting-next-request'});
    // Two requests before any answer: the turn is not known.
    appendFileSync(path,encode(request(id),request(id),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toEqual({state:'unavailable',reason:'turn-context-unavailable'});
    expect(reads).toBe(0);
    // No record, no ps: the transcript alone, as before.
    expect(orcaNextTurnEvidence({dataDir:join(directory,'none'),ps:()=>null},id,0)).toEqual({});
  }finally{rmSync(directory,{recursive:true,force:true});}
});

// 2026-12-14 v4422 real run: Claude Code 2.1.346 under Orca wrote only an `ai-title` row, no `custom-title`, so the chat
// 「Effort QA Drum Reversal」 ran Sonnet 5.5 · medium while its readback stayed unavailable. Orca's own record names it.
test('an Orca transcript without a custom-title row is bound through the one Orca record with exactly that name',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-orca-titled-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl'),other=crypto.randomUUID(),otherPath=join(directory,other+'.jsonl');
  const db=new Database(join(directory,ORCA_SESSION_DOMAIN_DB),{create:true});
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec('CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL)');
  const insert=(name:string,claude:string,provider='claude')=>db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
    .run(crypto.randomUUID(),JSON.stringify({provider,conversationName:name,providerHandleChain:[{handle:{sessionId:crypto.randomUUID()}},{handle:{provider,sessionId:claude}}]}));
  try{
    insert(title,id);insert('다른 대화',other);
    writeFileSync(path,encode({type:'ai-title',aiTitle:'요약 제목',sessionId:id},assistant(id,'claude-haiku-5-5','high')));
    writeFileSync(otherPath,encode({type:'custom-title',customTitle:'다른 대화',sessionId:other},assistant(other,'claude-haiku-5-5','high')));
    expect(readOrcaTitledClaudeSessions(directory,title)).toEqual([id]);
    expect(readOrcaTitledClaudeSessions(directory,"x' OR 1=1 --")).toEqual([]);
    const byId:Record<string,string>={[id]:path,[other]:otherPath};
    const recordTitled=(name:string)=>readOrcaTitledClaudeSessions(directory,name).flatMap(s=>byId[s]?[byId[s]!]:[]);
    // Without the record the title is unproven, as before.
    expect(await createClaudeDesktopTurnBinder(()=>[path,otherPath],'orca')(title,chosen)).toBe('target-unconfirmed');
    const bind=createClaudeDesktopTurnBinder(()=>[path,otherPath],'orca',{recordTitled});
    const binding=await bind(title,chosen);if(typeof binding==='string')throw Error(binding);
    expect(binding.starting).toMatchObject({model:'claude-haiku-5-5',effort:'high'});
    const next=binding.mark()!;
    appendFileSync(path,encode(request(id),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toMatchObject({state:'observed',source:'claude-orca-transcript',matches:true,next:{model:'claude-sonnet-5-5',effort:'high'}});
    // A transcript that carries another custom-title is never taken on the record's word.
    insert('세 번째',other);
    expect(await bind('세 번째',chosen)).toBe('target-unconfirmed');
    // Two records with one name are not guessed between.
    insert(title,crypto.randomUUID());
    expect(readOrcaTitledClaudeSessions(directory,title)).toEqual([]);
    expect(await bind(title,chosen)).toBe('target-unconfirmed');
    // A transcript carrying the title itself is bound without reading the record.
    let reads=0;
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-haiku-5-5','high')));
    const direct=await createClaudeDesktopTurnBinder(()=>[path],'orca',{recordTitled:()=>{reads++;return [];}})(title,chosen);
    expect(typeof direct).toBe('object');expect(reads).toBe(0);
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
