import {expect, test} from 'bun:test';
import {openOrcaProjectChat,readOrcaChatRecovery} from '../src/orcaProjectChat';
import {openNativeProjectChat} from '../src/nativeProjectChat';

const id = 'registered-id::/fixture/project';
const sessionId = 'first-chat-session';
const launch = (kind = 'structured', worktreeId = id) => ({
  ok: true, runtimeId: 'local-orca', result: {worktreeId, outcome: {kind, sessionId}},
});

test.each([
  {runtimeId:'local-orca',path:'/fixture/project',opens:true},
  {runtimeId:'restarted-orca',path:'/fixture/project',opens:false},
  {runtimeId:'local-orca',path:'/fixture/wrong-project',opens:false},
])('Orca checks the registered path and runtime after a lost repo add receipt ($runtimeId $path)',async({runtimeId,path,opens})=>{
  const calls:string[][]=[];
  const replies=[
    {ok:true,result:{runtime:{runtimeId:'local-orca'}}},
    {ok:false,errorCode:'selector_not_found',result:null},
    {ok:false,errorCode:'runtime_unavailable',result:null},
    {ok:true,runtimeId,result:{worktree:{id,path,hostId:'local'}}},
    launch(),
    {ok:true,runtimeId:'local-orca',result:{kind:'chat',orcaSessionId:sessionId,places:[]}},
    {ok:true,runtimeId:'local-orca',result:{status:'accepted',
      receipt:{v:1,kind:'chat',orcaSessionId:sessionId,delivery:'admitted_submitted'}}},
  ];
  const result=await openNativeProjectChat('/fixture/project',{surface:'orca-chat',agent:'codex',task:'One instruction'},{
    platform:'darwin',normalizePath:value=>value,
    paseo:{home:'',cli:null,runCli:async()=>{throw Error('Paseo called');},open:async()=>{throw Error('Paseo opened');},sleep:async()=>{}},
    orcaFolderKind:async()=> 'folder',
    orca:async args=>{
      calls.push(args);
      return replies[calls.length-1]!;
    },
  });
  expect(calls.slice(0,4)).toEqual([
    ['open','--environment','local'],
    ['worktree','show','--environment','local','--worktree','path:/fixture/project'],
    ['repo','add','--environment','local','--path','/fixture/project','--kind','folder'],
    ['worktree','show','--environment','local','--worktree','path:/fixture/project'],
  ]);
  if(opens){
    expect(result.body).toMatchObject({success:true,sessionId,chatKind:'structured',taskApplied:'initial-prompt'});
    expect(calls.slice(4).map(args=>args.slice(0,2))).toEqual([['agent','launch'],['agent','show'],['agent','send']]);
  }else{
    expect(result.body).toMatchObject({success:false,outcome:'unknown'});
    expect(calls).toHaveLength(4);
  }
});

test('Orca launches a chat in the exact project and sends the first message to that chat', async () => {
  const calls: string[][] = [];
  const result = await openOrcaProjectChat(id, 'codex', '-- first message', async args => {
    calls.push(args);
    if (args[1] === 'launch') return launch();
    if (args[1] === 'show') return {ok:true,runtimeId:'local-orca',
      result:{kind:'chat',orcaSessionId:sessionId,places:[]}};
    return {ok: true, runtimeId: 'local-orca', result: {
      status: 'accepted', receipt: {v: 1, kind: 'chat', orcaSessionId: sessionId, delivery: 'admitted_queued'},
    }};
  });
  expect(result).toEqual({ok: true, sessionId, taskApplied: true});
  expect(calls).toEqual([
    ['agent', 'launch', '--environment', 'local', '--agent', 'codex', '--worktree', `id:${id}`, '--surface', 'chat', '--focus'],
    ['agent', 'show', '--environment', 'local', '--id', `orca_session_id:${sessionId}`],
    ['agent', 'send', '--environment', 'local', '--id', `orca_session_id:${sessionId}`, '--text=-- first message'],
  ]);
});

test('Orca never sends the first message to a fallback terminal or the wrong workspace', async () => {
  for (const reply of [launch('terminal'), launch('structured', 'another-project'), {ok: false, result: null}]) {
    const calls: string[][] = [];
    const result = await openOrcaProjectChat(id, 'claude', 'First message', async args => {
      calls.push(args);
      return reply;
    });
    expect(result).toMatchObject({ok: false, unknown: true});
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('First message');
  }
});

test('an Orca terminal fallback closes only the new pane after confirming runtime and worktree', async () => {
  const handle = 'term_df08958b-a8ea-4a0e-8c97-2e5269c891da';
  const replies = [
    {ok: true, runtimeId: 'local-orca', result: {worktreeId: id, outcome: {kind: 'terminal', handle}}},
    {ok: true, runtimeId: 'local-orca', result: {terminal: {handle, worktreeId: id}}},
    {ok: true, runtimeId: 'local-orca', result: {close: {handle, ptyKilled: true}}},
  ];
  const calls: string[][] = [];
  const result = await openOrcaProjectChat(id, 'claude', 'Do not deliver to a terminal', async args => {
    calls.push(args);
    return replies[calls.length - 1]!;
  });
  expect(result).toEqual({ok: false, error: expect.stringContaining('터미널을 닫았습니다')});
  expect(calls.slice(1)).toEqual([
    ['terminal', 'show', '--environment', 'local', '--terminal', handle],
    ['terminal', 'close', '--environment', 'local', '--terminal', handle],
  ]);
  expect(calls.flat()).not.toContain('Do not deliver to a terminal');

  const otherRuntime = {...replies[1]!, runtimeId: 'restarted-orca'};
  const wrongWorktree = {...replies[1]!, result: {terminal: {handle, worktreeId: 'another-project'}}};
  for (const mismatch of [otherRuntime, wrongWorktree]) {
    const seen: string[][] = [];
    const refused = await openOrcaProjectChat(id, 'claude', undefined, async args => {
      seen.push(args);
      return args[1] === 'launch' ? replies[0]! : mismatch;
    });
    expect(refused).toMatchObject({ok: false, unknown: true});
    expect(seen.map(args => args[1])).toEqual(['launch', 'show']);
  }

  const failedClose = await openOrcaProjectChat(id, 'claude', undefined, async args => {
    if (args[1] === 'launch') return replies[0]!;
    if (args[1] === 'show') return replies[1]!;
    return {...replies[2]!, result: {close: {handle, ptyKilled: false}}};
  });
  expect(failedClose).toMatchObject({ok: false, unknown: true});
});

test('an Orca launch receipt alone cannot authorize input in a changed runtime or workspace', async () => {
  for (const [runtimeId,worktreeId] of [['restarted-orca',id],['local-orca','another-project']]){
    const calls:string[]=[];
    const result=await openOrcaProjectChat(id,'codex','Do not send this',async args=>{
      calls.push(args[1]!);
      return args[1]==='launch'?launch():{ok:true,runtimeId,result:{
        kind:'chat',orcaSessionId:sessionId,places:[{kind:'chat',worktreeId}],
      }};
    });
    expect(result).toMatchObject({ok:false,unknown:true});
    expect(calls).toEqual(['launch','show']);
  }
});

const operationId = '1797126800000-2bc947113b9f4ff5acff45aa134b7640';
const sendId = 'df08958b-a8ea-4a0e-8c97-2e5269c891da';
const checkedChat = {ok:true,runtimeId:'local-orca',result:{kind:'chat',orcaSessionId:sessionId,places:[]}};
const checkedWorktree = {ok:true,runtimeId:'local-orca',result:{worktree:{id,hostId:'local'}}};

test('a temporarily unknown Orca chat is read again before sending the first message once', async () => {
  const calls: string[][] = [];
  let reads=0;
  const result=await openOrcaProjectChat(id,'codex','One message',async args=>{
    calls.push(args);
    if(args[1]==='launch')return launch();
    if(args[1]==='show')return ++reads===1
      ?{ok:false,runtimeId:'local-orca',errorCode:'agent_unknown',result:null}
      :checkedChat;
    return {ok:true,runtimeId:'local-orca',result:{status:'accepted',receipt:{
      v:1,kind:'chat',orcaSessionId:sessionId,delivery:'admitted_submitted',
    }}};
  },'local-orca');
  expect(result).toEqual({ok:true,sessionId,taskApplied:true});
  expect(calls.map(args=>args[1])).toEqual(['launch','show','show','send']);
  expect(calls[2]).toEqual(calls[1]!);
  expect(calls[3]).toContain(`orca_session_id:${sessionId}`);
});

test.each([
  {errorCode:'runtime_timeout',runtimeId:undefined,reads:2},
  {errorCode:'runtime_unavailable',runtimeId:'local-orca',reads:2},
  {errorCode:'agent_unknown',runtimeId:'replacement-orca',reads:1},
  {errorCode:'runtime_access_denied',runtimeId:'local-orca',reads:1},
])('Orca bounds the chat read and resumes no input after $errorCode ($runtimeId)',async({errorCode,runtimeId,reads})=>{
  const calls:string[][]=[];
  const result=await openOrcaProjectChat(id,'codex','Do not send',async args=>{
    calls.push(args);
    if(args[1]==='launch')return launch();
    return {ok:false,runtimeId,errorCode,result:null};
  },'local-orca');
  expect(result).toMatchObject({ok:false,unknown:true});
  expect(calls.map(args=>args[1])).toEqual(['launch',...Array.from({length:reads},()=> 'show')]);
});

test('a replacement Orca runtime cannot verify a chat after a timing failure', async () => {
  const commands:string[]=[];
  let reads=0;
  const result=await openOrcaProjectChat(id,'codex','Do not send',async args=>{
    commands.push(args[1]!);
    if(args[1]==='launch')return launch();
    return ++reads===1?{ok:false,errorCode:'runtime_timeout',result:null}:{...checkedChat,runtimeId:'replacement-orca'};
  },'local-orca');
  expect(result).toMatchObject({ok:false,unknown:true});
  expect(commands).toEqual(['launch','show','show']);
});

test('Orca recovers both lost replies by their original native IDs and verifies the final receipt', async () => {
  const calls: string[][] = [];
  const task = '-- first message\naccept once';
  const result = await openOrcaProjectChat(id, 'codex', task, async args => {
    calls.push(args);
    if (args[0] === 'worktree') return checkedWorktree;
    if (args[1] === 'launch') return args.includes('--retry-launch')
      ? {...launch(),result:{...launch().result,operationId}}
      : {ok:false,result:null,recovery:{kind:'launch',id:operationId}};
    if (args[1] === 'show') return checkedChat;
    return args.includes('--retry-request')
      ? {ok:true,runtimeId:'local-orca',result:{status:'accepted',receipt:{v:1,kind:'chat',orcaSessionId:sessionId,requestId:sendId,delivery:'admitted_submitted'}}}
      : {ok:false,result:null,recovery:{kind:'send',id:sendId}};
  },'local-orca');
  expect(result).toEqual({ok:true,sessionId,taskApplied:true});
  const launches=calls.filter(args=>args[1]==='launch');
  const sends=calls.filter(args=>args[1]==='send');
  expect(launches).toHaveLength(2);
  expect(sends).toHaveLength(2);
  expect(launches[1]).toEqual([...launches[0]!,'--retry-launch',operationId]);
  expect(sends[1]).toEqual([...sends[0]!,'--retry-request',sendId]);
});

test('recovery only reads structured IDs reported for an unknown Orca outcome', () => {
  const launchError={code:'agent_session_operation_unknown',data:{operationId,launchOutcome:'unknown',retrySafe:true}};
  expect(readOrcaChatRecovery('launch',launchError)).toEqual({kind:'launch',id:operationId});
  expect(readOrcaChatRecovery('launch',{...launchError,data:{...launchError.data,retrySafe:false}})).toBeUndefined();
  expect(readOrcaChatRecovery('launch',{...launchError,data:{...launchError.data,operationId:'--help'}})).toBeUndefined();
  expect(readOrcaChatRecovery('launch',{code:launchError.code,message:`Reissue --retry-launch ${operationId}`})).toBeUndefined();
  expect(readOrcaChatRecovery('send',{code:'runtime_timeout',data:{orchestrationRequestId:sendId}})).toEqual({kind:'send',id:sendId});
  expect(readOrcaChatRecovery('send',{code:'operation_unknown',data:{requestId:sendId}})).toEqual({kind:'send',id:sendId});
  expect(readOrcaChatRecovery('send',{code:'runtime_timeout',data:{requestId:sendId}})).toBeUndefined();
  expect(readOrcaChatRecovery('send',{code:'invalid_argument',data:{orchestrationRequestId:sendId}})).toBeUndefined();
});

test('a replacement Orca runtime prevents native launch recovery and input', async () => {
  const commands: string[] = [];
  const result=await openOrcaProjectChat(id,'codex','Untouched',async args=>{
    commands.push(args[1]!);
    return args[1]==='launch'?{ok:false,result:null,recovery:{kind:'launch',id:operationId}}
      :{...checkedWorktree,runtimeId:'replacement'};
  },'local-orca');
  expect(result).toMatchObject({ok:false,unknown:true});
  expect(commands).toEqual(['launch','show']);
});

test('unconfirmed replies with another operation or a changed chat do not confirm delivery',async()=>{
  for(const failure of ['launch-operation','chat-runtime','send-request']){
    let shows=0,sends=0;
    const result=await openOrcaProjectChat(id,'codex','Untouched',async args=>{
      if(args[0]==='worktree')return checkedWorktree;
      if(args[1]==='launch'){
        if(failure!=='launch-operation')return launch();
        return args.includes('--retry-launch')?{...launch(),result:{...launch().result,operationId:'different'}}
          :{ok:false,result:null,recovery:{kind:'launch',id:operationId}};
      }
      if(args[1]==='show')return ++shows===2&&failure==='chat-runtime'?{...checkedChat,runtimeId:'replacement'}:checkedChat;
      sends++;
      return args.includes('--retry-request')?{ok:true,runtimeId:'local-orca',result:{status:'accepted',receipt:{
        v:1,kind:'chat',orcaSessionId:sessionId,requestId:'df08958b-a8ea-4a0e-8c97-2e5269c891db',delivery:'admitted_queued',
      }}}:{ok:false,result:null,recovery:{kind:'send',id:sendId}};
    },'local-orca');
    if(failure==='launch-operation')expect(result).toMatchObject({ok:false,unknown:true});
    else expect(result).toEqual({ok:true,sessionId,taskApplied:false});
    expect(sends).toBe(failure==='launch-operation'?0:failure==='chat-runtime'?1:2);
  }
});
