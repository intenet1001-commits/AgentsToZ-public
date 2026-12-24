import {expect,test} from 'bun:test';
import {hasOrcaProviderAncestor,orcaAgentSessionFromEnv,verifyOrcaAgentSession} from '../src/orcaAgentIdentity';
import {createComputerCallerHostResolver,psProcessTable,type ComputerCallerHost} from '../src/computerUseCallerHost';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {computerUseEffortMcpRequest} from '../src/computerUseEffortMcp';

// 「Orca 신원」 (design §3.2-1, §5-7): an AI may name its Orca chat, but only the MCP server's own environment and an
// `orca-provider-exec` in the caller's process chain confirm it. A fake process table only — no real processes are read.
const session='284df2c2-0000-4000-8000-000000000001',other='284df2c2-0000-4000-8000-000000000002';
const table=psProcessTable([
  '  1     0 /sbin/launchd',
  '100     1 /Applications/Orca.app/Contents/MacOS/Orca',
  '200   100 /Applications/Orca.app/Contents/Resources/bin/orca-provider-exec',
  '300   200 /Users/me/.local/bin/claude',
  '400   300 /Users/me/.agentstoz/bin/agentstoz-use-mcp',
  '500     1 /Applications/Ghostty.app/Contents/MacOS/ghostty',
  '600   500 /Users/me/.local/bin/claude',
  '700   600 /Users/me/.agentstoz/bin/agentstoz-use-mcp',
  '800   999 /Users/me/.agentstoz/bin/agentstoz-use-mcp',
].join('\n'));

test('the caller chain passes orca-provider-exec only for an Orca chat; a broken chain is not one',()=>{
  expect(hasOrcaProviderAncestor(400,table)).toBe(true);
  expect(hasOrcaProviderAncestor(700,table)).toBe(false);
  expect(hasOrcaProviderAncestor(800,table)).toBe(false);
});

test('a named chat is confirmed only by the MCP server environment and the ancestor together',()=>{
  expect(orcaAgentSessionFromEnv({ORCA_AGENT_SESSION_ID:session})).toBe(session);
  expect(orcaAgentSessionFromEnv({ORCA_AGENT_SESSION_ID:'not-a-session'})).toBeNull();
  expect(orcaAgentSessionFromEnv({})).toBeNull();
  expect(verifyOrcaAgentSession({claimed:session,env:session,ancestor:true})).toEqual({state:'confirmed',sessionId:session});
  expect(verifyOrcaAgentSession({claimed:session,env:other,ancestor:true})).toEqual({state:'unconfirmed',reason:'mismatch'});
  expect(verifyOrcaAgentSession({claimed:session,env:undefined,ancestor:true})).toEqual({state:'unconfirmed',reason:'no-env'});
  expect(verifyOrcaAgentSession({claimed:session,env:session,ancestor:false})).toEqual({state:'unconfirmed',reason:'no-ancestor'});
  expect(verifyOrcaAgentSession({claimed:'x',env:'x',ancestor:true})).toEqual({state:'unconfirmed',reason:'invalid'});
});

test('the caller-host resolver marks an orca-provider-exec ancestor from the same process table',async()=>{
  // lsof names the peer process; ps lists the same table; plutil names each enclosing app.
  const run=(peer:number)=>async(file:string,args:readonly string[])=>file==='/usr/sbin/lsof'?`p${peer}\np9\n`
    :file==='/bin/ps'?[...table].map(([pid,row])=>`${pid} ${row.ppid} ${row.command}`).join('\n')
    :String(args.at(-1)).includes('Orca.app')?'com.stablyai.orca':'com.mitchellh.ghostty';
  const orca=await createComputerCallerHostResolver({run:run(400),ownPid:9,platform:'darwin'})({peerPort:50000});
  expect(orca).toEqual({state:'known',bundleIds:['com.stablyai.orca'],orcaProvider:true});
  const terminal=await createComputerCallerHostResolver({run:run(700),ownPid:9,platform:'darwin'})({peerPort:50000});
  expect(terminal).toEqual({state:'known',bundleIds:['com.mitchellh.ghostty']});
});

test('an Orca boundary naming a chat moves nothing unless both checks agree; without a name it is as before',async()=>{
  const orcaApp='com.stablyai.orca';
  const fromOrca:ComputerCallerHost={state:'known',bundleIds:[orcaApp],orcaProvider:true};
  const noAncestor:ComputerCallerHost={state:'known',bundleIds:['com.mitchellh.ghostty']};
  const host=new ComputerUseEffort(()=>1_000_000,true);
  host.setScopeFence({take:()=>({takenAt:0,globals:{}})});
  let calls=0;
  const call=async(body:any)=>{calls++;
    if(body.operation==='scope-status')return {success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+calls,observation:{foreground:{bundleId:orcaApp},applications:[{id:'target_app',bundleId:orcaApp}]},image:{data:'AAAA'}};
    return {success:true};};
  const boundary=(requestId:string,extra:Record<string,unknown>)=>({operation:'effort-boundary',requestId,phase:'implementation',context:'구현',bundleId:orcaApp,conversation:'Orca 대화',...extra});
  for(const [caller,env,reason] of [[fromOrca,other,'mismatch'],[fromOrca,undefined,'no-env'],[noAncestor,session,'no-ancestor']] as const){
    const out=await host.agent('controller_'+reason,boundary('identity_'+reason,{agentSession:session,...(env?{agentSessionEnv:env}:{})}),call,caller);
    expect(out).toMatchObject({success:true,skipped:'target-unconfirmed',identity:reason});
    expect(out.guidance).toContain('ORCA_AGENT_SESSION_ID');
  }
  expect(calls).toBe(0);
  const confirmed=await host.agent('controller_ok',boundary('identity_ok',{agentSession:session,agentSessionEnv:session}),call,fromOrca);
  expect(confirmed.task?.state).toBe('observing');
  expect((await host.agent('controller_plain',boundary('identity_plain',{}),call,fromOrca)).task?.state).toBe('observing');
  // Another app never takes it, and the AI cannot send the server's own environment through the tool.
  await expect(host.agent('controller_x',{...boundary('identity_x',{agentSession:session}),bundleId:'com.anthropic.claudefordesktop'},call)).rejects.toThrow();
  expect(computerUseEffortMcpRequest({operation:'boundary',requestId:'r',phase:'implementation',context:'c',bundleId:orcaApp,conversation:'c',agentSession:session}))
    .toMatchObject({operation:'effort-boundary',agentSession:session});
  expect(()=>computerUseEffortMcpRequest({operation:'boundary',requestId:'r',phase:'implementation',context:'c',bundleId:orcaApp,conversation:'c',agentSession:session,agentSessionEnv:session})).toThrow();
});
