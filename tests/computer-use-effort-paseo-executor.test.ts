import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {createPaseoNativeExecutor,type PaseoNativeExecutor} from '../src/computerUseEffortPaseoExecutor';
import {setPaseoThinkingForConversation,type PaseoThinkingAgent} from '../src/computerUseEffortPaseoNative';
import {createPaseoThinkingReceiptStore} from '../src/computerUseEffortPaseoReceipts';
import {computerUseEffortMcpRequest} from '../src/computerUseEffortMcp';
import {PASEO_EFFORT_APP} from '../src/computerUseEffortDesktopSelection';

const title='Paseo 대화 검증';
const id='f60bf178-a157-4200-b000-034f59604735';
const at=Date.UTC(2026,11,15);
const back={model:'Claude Haiku 4.5',modelId:'claude-haiku-4-5',previous:'medium',effort:'high',effective:'high'} as const;
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const tick=()=>Bun.sleep(0);
const call=async()=>{throw Error('screen not available');};
const host={bundleId:PASEO_EFFORT_APP,conversation:title,level:'high',requestId:'paseo-host-turn-1234'} as const;
const own={state:'known',bundleIds:[PASEO_EFFORT_APP]} as const;
const phase={operation:'effort-boundary',bundleId:PASEO_EFFORT_APP,conversation:title,paseoAgentEnv:id,
  requestId:'paseo-ai-turn-1234',phase:'implementation',
  context:'Change the concurrent runtime, privilege boundary, daemon transport recovery and durability across a restart.'};
const selection={model:'Sonnet 5.5',modelId:'claude-sonnet-5-5',effort:'medium',provider:'Claude Code'} as const;

test('host and its exact own app use native confirmation and publish actual provenance without the helper',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  const seen:string[]=[];
  service.setPaseoNative({title:async()=>title,execute:async job=>{
    expect(job.active()).toBe(true);seen.push(job.selfAgentId??'host');
    return {state:'done',confirmed:back,write:true};
  },reconcile:async()=>null},()=>true);
  expect(service.queueHostBoundary(host).helperJob).toMatchObject({state:'sending',execution:'paseo-native'});
  await tick();
  expect(service.helperJobs().at(-1)).toMatchObject({state:'done',verification:'native-readback'});
  expect(service.queueHostBoundary(host).helperJob.state).toBe('done');
  expect((await service.agent('local-cli',phase,call,own)).helperJob.state).toBe('sending');
  await tick();
  const result=await service.agent('local-cli',{operation:'effort-status'},call,own);
  expect(result.conversationContext).toMatchObject({verification:'native-readback',effort:'high',effectiveEffort:'high',appliesFrom:'next-request'});
  expect(result.helperJob.report).toBeUndefined();
  expect(seen).toEqual(['host',id]);
});

test('a named own Paseo Claude conversation routes an explicit pair through the authorized daemon',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  const seen:string[]=[];
  service.setPaseoNative({title:async()=>title,execute:async job=>{
    expect(job.active()).toBe(true);
    expect(job.selfAgentId).toBe(id);
    seen.push(job.modelId??'effort-only');
    return {state:'done',write:true,confirmed:{...back,...selection,previousModel:back.modelId}};
  },reconcile:async()=>null},()=>true);
  expect((await service.agent('local-cli',{...phase,selection},call,own)).helperJob).toMatchObject({execution:'paseo-native'});
  await tick();
  const status=await service.agent('local-cli',{operation:'effort-status'},call,own);
  expect(status.conversationContext).toMatchObject({model:selection.model,previousModel:back.modelId,effort:selection.effort,verification:'native-readback'});
  expect(seen).toEqual([selection.modelId]);
});

test('effort-only mode drops the selected model before the native Paseo write',async()=>{
  const service=new ComputerUseEffort(()=>at,true,undefined,undefined,undefined,undefined,()=>false);
  const seen:(string|undefined)[]=[];
  service.setPaseoNative({title:async()=>title,execute:async job=>{
    seen.push(job.modelId);
    return {state:'done',confirmed:back,write:true};
  },reconcile:async()=>null},()=>true);
  expect(await service.agent('local-cli',{...phase,selection},call,own)).toMatchObject({modelSkipped:'scope-effort-only'});
  await tick();
  expect(seen).toEqual([undefined]);
});

test('a partially applied native pair is shown as unresolved and cannot fall through to the picker',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  let commandCount=0,helperCount=0;
  service.setHelper({dispatch:async()=>{helperCount++;return 'sent';}});
  service.setPaseoNative({title:async()=>title,execute:async job=>{
    commandCount++;
    return {state:'unknown',reason:'paseo-pair-partial',receiptId:job.id};
  },reconcile:async()=>null},()=>true);
  await service.agent('local-cli',{...phase,selection},call,own);
  await tick();
  const status=await service.agent('local-cli',{operation:'effort-status'},call,own);
  expect(status.helperJob).toMatchObject({state:'unknown',reason:'paseo-pair-partial'});
  expect(status.conversationContext).toBeUndefined();
  expect(status.guidance).toContain('한 값만');
  expect((await service.agent('local-cli',{...phase,selection,requestId:'paseo-ai-turn-9999'},call,own)).skipped).toBe('paseo-native-pending');
  expect(commandCount).toBe(1);
  expect(helperCount).toBe(0);
});

test('a different original receipt resolves its own result without sending the pending request',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  let writes=0,screen=0,checked='',original='';
  service.setHelper({dispatch:async()=>{screen++;return 'sent';}});
  service.setPaseoNative({title:async()=>title,execute:async job=>{
    original=job.id;
    writes++;return {state:'unknown',reason:'write-outcome-unknown',receiptId:'original-receipt-1234'};
  },reconcile:async(_title,receiptId)=>{checked=receiptId;return back;}},()=>true);
  await service.agent('local-cli',phase,call,own);
  await tick();
  expect((await service.agent('local-cli',phase,call,own)).helperJob.state).toBe('unknown');
  expect(service.queueHostBoundary(host).skipped).toBe('ai-boundary-active');
  expect((await service.agent('local-cli',{...phase,requestId:'paseo-ai-turn-9999'},call,own)).skipped).toBe('paseo-native-pending');
  const status=await service.agent('local-cli',{operation:'effort-status'},call,own);
  expect(status.helperJob).toMatchObject({jobId:original,state:'held',reason:'prior-receipt-recovered'});
  expect(status.conversationContext).toMatchObject({id:'original-receipt-1234',effort:'high',verification:'native-readback'});
  expect(checked).toBe('original-receipt-1234');
  expect(writes).toBe(1);
  expect(screen).toBe(0);
});

test('a recovered receipt for the same job confirms that job',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  let original='';
  service.setPaseoNative({title:async()=>title,execute:async job=>{
    original=job.id;
    return {state:'unknown',reason:'write-outcome-unknown'};
  },reconcile:async(_title,receiptId)=>receiptId===original?back:null},()=>true);
  await service.agent('local-cli',phase,call,own);
  await tick();
  const status=await service.agent('local-cli',{operation:'effort-status'},call,own);
  expect(status.helperJob).toMatchObject({jobId:original,state:'done',verification:'native-readback'});
  expect(status.conversationContext).toMatchObject({id:original,effort:'high'});
});

test('an earlier confirmed receipt leaves the newly requested level held',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  service.setPaseoNative({title:async()=>title,execute:async()=>({
    state:'done',confirmed:back,write:false,receiptId:'previous-receipt-1234',
  }),reconcile:async()=>null},()=>true);
  service.queueHostBoundary({...host,level:'medium'});
  await tick();
  expect(service.helperJobs().at(-1)).toMatchObject({requested:'medium',state:'held',reason:'prior-receipt-recovered'});
  expect(service.helperJobs().at(-1)?.verification).toBeUndefined();
});

test('standing permission selects the native route; an unread daemon alone may use the helper',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  let writes=0,screen=0,allowed=true;
  service.setHelper({dispatch:async()=>{screen++;return 'sent';}});
  service.setPaseoNative({title:async()=>title,execute:async()=>{
    writes++;return {state:'fallback',reason:'daemon-unreadable'};
  },reconcile:async()=>null},()=>allowed);
  service.queueHostBoundary(host);
  await tick();
  expect(writes).toBe(1);expect(screen).toBe(1);
  allowed=false;
  service.queueHostBoundary({...host,conversation:'다른 봇',requestId:'paseo-host-turn-9999'});
  await tick();
  expect(writes).toBe(1);
  expect(service.helperJobs().at(-1)?.execution).toBeUndefined();
});

test('durable reservation fences the original daemon, verifies config, and blocks fallback on unknown write',async()=>{
  const home=mkdtempSync(join(tmpdir(),'atz-paseo-executor-'));roots.push(home);
  const receiptPath=join(home,'receipt.json'),config=join(home,'config.json');
  writeFileSync(config,'{}');
  const change={serverId:'local_1',agentId:id,sessionId:id,title,model:back.modelId,requested:'high'} as const;
  let writes=0,observations=0,configured=false;
  const bind=async(_name:string,expected:{modelId?:string;effort:string})=>{
    expect(expected).toEqual({modelId:back.modelId,effort:'high'});
    return {sessionId:id,starting:{model:back.modelId,effort:'medium',turnId:'tester',observedAt:at},
      mark:()=>()=>({state:'awaiting-next-request'} as const)};
  };
  const execute=createPaseoNativeExecutor({home,receiptPath,bind,authorize:async()=>true,now:()=>at,run:async(_home,_target,a)=>{
    expect(await a.runtime({id,sessionId:id,model:back.modelId} as PaseoThinkingAgent)).toMatchObject({effort:'medium'});
    expect(a.recordPending(change,'medium')).toBe(true);
    writes++;writeFileSync(config,'{"changed":true}');
    return {state:'unknown',change};
  },read:async()=>{
    observations++;
    return configured?{state:'observed',configured:'high',effective:'high'}:{state:'pending',configured:'medium'};
  }});
  const job={id:'operation-1234',title,tier:'high',active:()=>true,previousOwnEffort:()=>false} as const;
  expect(await execute.execute(job)).toEqual({state:'scope-changed',reason:'paseo-config-changed'});
  expect(createPaseoThinkingReceiptStore(receiptPath).pending()).toMatchObject([{requestId:job.id}]);
  expect(await execute.execute({...job,id:'operation-5678'})).toMatchObject({state:'unknown',receiptId:job.id});
  expect(await execute.execute({...job,title:'다른 대화',selfAgentId:id})).toEqual({state:'held',reason:'target-unconfirmed'});
  configured=true;
  expect(await execute.execute({...job,id:'operation-5678',tier:'low'})).toMatchObject({
    state:'done',receiptId:job.id,write:false,confirmed:{effort:'high'},
  });
  expect(writes).toBe(1);expect(observations).toBe(2);
});


test('MCP arguments cannot inject Paseo process identity',()=>{
  expect(()=>computerUseEffortMcpRequest({operation:'boundary',requestId:phase.requestId,phase:phase.phase,context:phase.context,
    bundleId:phase.bundleId,conversation:title,paseoAgentEnv:id})).toThrow();
});

test('a partial Paseo pair remains pending across a restart and blocks any second command',async()=>{
  const home=mkdtempSync(join(tmpdir(),'atz-paseo-pair-executor-'));roots.push(home);
  const receiptPath=join(home,'receipt.json');
  writeFileSync(join(home,'config.json'),'{}');
  const pair={serverId:'local_1',agentId:id,sessionId:id,title,model:back.modelId,requestedModel:selection.modelId,requested:'medium'} as const;
  const job={id:'operation-1234',title,tier:'medium',modelId:selection.modelId,active:()=>true,previousOwnEffort:()=>false} as const;
  let commands=0,confirmed=false;
  const options:Parameters<typeof createPaseoNativeExecutor>[0]={
    home,receiptPath,authorize:async()=>true,now:()=>at,
    bind:async(_title,expected)=>{
      expect(expected).toEqual({modelId:selection.modelId,effort:'medium'});
      return {sessionId:id,starting:{model:back.modelId,effort:'high',turnId:'tester',observedAt:at},
        mark:()=>()=>({state:'awaiting-next-request'})};
    },
    run:async(_home,target,a)=>{
      commands++;
      expect(target.modelId).toBe(selection.modelId);
      await a.runtime({id,sessionId:id,model:back.modelId} as PaseoThinkingAgent);
      expect(a.recordPending(pair,'high')).toBe(true);
      return {state:'unknown',change:pair,partial:true};
    },
    read:async(_home,receipt)=>{
      expect(receipt).toMatchObject({...pair,previous:'high'});
      return confirmed?{state:'observed',configured:'medium',effective:'medium'}
        :{state:'partial',model:selection.modelId,configured:'high'};
    },
  };
  expect(await createPaseoNativeExecutor(options).execute(job)).toMatchObject({state:'unknown',reason:'paseo-pair-partial'});
  const restarted=createPaseoNativeExecutor(options);
  expect(restarted.screenBlocked?.(title)).toBe(true);
  expect(await restarted.execute({...job,id:'operation-5678'})).toMatchObject({state:'unknown',reason:'paseo-pair-partial',receiptId:job.id});
  expect(await restarted.reconcile(title,job.id)).toBeNull();
  confirmed=true;
  expect(await restarted.reconcile(title,job.id)).toMatchObject({modelId:selection.modelId,previousModel:back.modelId,effort:'medium'});
  expect(restarted.screenBlocked?.(title)).toBe(false);
  expect(commands).toBe(1);
});

test('Jev can size the local Paseo conversation before the native effort command',async()=>{
  const service=new ComputerUseEffort(()=>at,true);
  let requested='';
  service.setJevEffort(async()=> 'low');
  service.setPaseoNative({title:async()=>title,execute:async job=>{
    expect(job.selfAgentId).toBe(id);
    requested=job.tier;
    return {state:'done',confirmed:{...back,effort:job.tier,effective:job.tier},write:true};
  },reconcile:async()=>null},()=>true);
  await service.agent('local-cli',{...phase,context:'Find problems in the settings panel and fix the missing action.'},call,own);
  await tick();
  expect(requested).toBe('low');
  expect(service.helperJobs().at(-1)).toMatchObject({execution:'paseo-native',requested:'low',state:'done'});
});

for(const timing of ['before-write','after-write'] as const){
  test(`Paseo preserves the native receipt boundary when Jev stops ${timing}`,async()=>{
    const home=mkdtempSync(join(tmpdir(),'atz-paseo-jev-'));roots.push(home);
    const receiptPath=join(home,'receipt.json');
    writeFileSync(join(home,'config.json'),'{}');
    const receipts=createPaseoThinkingReceiptStore(receiptPath);
    let epoch:number|null=1,authorizations=0,decisions=0;
    const writes:string[]=[],marks:string[]=[];
    let agent:PaseoThinkingAgent={id,title,provider:'claude',model:back.modelId,cwd:home,status:'running',activeTurn:true,
      archived:false,internal:false,background:false,sessionId:id,thinkingOptionId:'high',effectiveThinkingOptionId:'high'};
    const native=createPaseoNativeExecutor({home,receiptPath,now:()=>at,authorize:async()=>{
      if(++authorizations===1&&timing==='before-write')epoch=null;
      return true;
    },bind:async(_title,expected)=>({sessionId:id,starting:{model:back.modelId,effort:'high',turnId:'fixture-turn',observedAt:at},
      mark:()=>{marks.push(expected.effort);return ()=>({state:'awaiting-next-request'} as const);}}),
    run:async(_home,target,authority)=>setPaseoThinkingForConversation({serverId:'local_1',current:()=>true,canWrite:()=>true,
      list:async()=>({complete:true,agents:[agent]}),read:async()=>agent,
      models:async()=>[{id:back.modelId,label:back.model,levels:['low','medium','high']}],
      set:async(_id,effort)=>{
        expect(receipts.pending()).toMatchObject([{requested:effort,previous:'high'}]);
        writes.push(effort);
        if(timing==='after-write'){epoch=null;throw Error('daemon reply lost');}
        agent={...agent,thinkingOptionId:effort};return {type:'configured'};
      },
    },target,authority)});
    const service=new ComputerUseEffort(()=>at,true);
    service.setJevEffort(Object.assign(async()=>{decisions++;return 'low' as const;},{activeEpoch:()=>epoch}));
    service.setPaseoNative(native,()=>true);
    const started=await service.agent('local-cli',{...phase,context:'Find problems in the settings panel and fix the missing action.'},call,own);
    await tick();
    const job=service.helperJobs().at(-1);
    expect(decisions).toBe(1);
    if(timing==='before-write'){
      expect(job).toMatchObject({jobId:started.helperJob.jobId,requested:'medium',state:'done',verification:'native-readback'});
      expect(authorizations).toBe(2);
      expect(writes).toEqual(['medium']);expect(marks).toEqual(writes);expect(receipts.pending()).toEqual([]);
    }else{
      expect(job).toMatchObject({jobId:started.helperJob.jobId,requested:'low',state:'unknown'});
      expect(authorizations).toBe(1);
      expect(writes).toEqual(['low']);expect(marks).toEqual(writes);
      expect(receipts.pending()).toMatchObject([{requestId:started.helperJob.jobId,requested:'low'}]);
    }
  });
}
