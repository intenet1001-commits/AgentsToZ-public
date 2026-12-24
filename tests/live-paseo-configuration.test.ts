import {describe,expect,test} from 'bun:test';
import type {PaseoProviderModelsResult} from '@getpaseo/client';
import {applyPaseoAutomaticConfiguration,selectPaseoAutomaticConfiguration} from '../src/livePaseoConfiguration';
import type {LivePaseoTurn} from '../src/livePaseoTurn';

const agentId='3ee8b689-1893-43e3-bdcb-d2b43494ca92';
const serverId='srv_original';
const application={bundleId:'sh.paseo.desktop',pid:1234,processStart:'2345'};
const process=JSON.stringify([application.bundleId,application.pid,application.processStart]);
const levels=['low','medium','high'].map(id=>({id,label:id[0]!.toUpperCase()+id.slice(1)}));
const models=[{id:'gpt-6.2-sol',label:'GPT-6.2 Sol'},{id:'gpt-6.2-astra',label:'GPT-6.2 Astra'}]
  .map(row=>({...row,provider:'codex' as const,thinkingOptions:levels}));
const catalog:PaseoProviderModelsResult={provider:'codex',models,fetchedAt:'2026-11-27T01:00:00Z',requestId:'catalog'};
const before={model:'gpt-6.2-sol',effort:'low'};
const task='Review the architecture for a race condition';

function pickerFixture(changedIdentity?:'agent'|'server',staleSelectionReads=0){
  let configured=false,model=before.model,effort=before.effort,focused=true,observation=0;
  const presses:string[]=[],ids=new Set<string>();
  const turn={
    planConfiguration:async()=>selectPaseoAutomaticConfiguration(task,{model,effort},catalog),
    readConfiguration:async()=>({model,effort}),
  } as LivePaseoTurn;
  const scope={
    observe:async()=>{
      const stale=configured&&staleSelectionReads>0;
      if(stale)staleSelectionReads--;
      return {success:true,observationId:`view-${++observation}`,observation:{
      scope:{kind:'application',application},paseoAgentId:changedIdentity==='agent'&&configured?'other':agentId,
      paseoServerId:changedIdentity==='server'&&configured?'srv_otherhost':serverId,
      elements:[{role:'window'},{role:'textarea',name:'Message agent...',focused,value:''},
        {role:'button',name:`AgentsToZ composer ${serverId} ${agentId}`,ref:'focus'},
        {role:'button',name:`AgentsToZ set high ${serverId} ${agentId}`,ref:'preset'},
        {role:'button',name:`Select model (${models.find(item=>item.id===(stale?before.model:model))?.label})`,ref:'model'},
        {role:'button',name:`Select thinking option (${levels.find(item=>item.id===(stale?before.effort:effort))?.label})`,ref:'effort'}]}};},
    press:async(observationId:string,ref:string,requestId:string)=>{
      expect(observationId).toBe(`view-${observation}`);
      expect(ids.has(requestId)).toBe(false);ids.add(requestId);presses.push(ref);
      if(ref==='preset'){configured=true;focused=false;model='gpt-6.2-astra';effort='high';}
      if(ref==='focus')focused=true;
      return {receipt:{requestId,state:'dispatched-unverified'}};
    },
    type:async()=>{throw Error('The picker cannot type into the draft');},
    release:()=>{},
  };
  return {presses,apply:()=>applyPaseoAutomaticConfiguration({scope,turn,serverId,agentId,process,requestId:'request-1',allowed:()=>true,wait:async()=>{}})};
}

describe('Paseo automatic model and effort',()=>{
  test('selects a same-generation model and keeps the active provider',()=>{
    expect(selectPaseoAutomaticConfiguration(task,before,catalog)).toMatchObject({model:{id:'gpt-6.2-astra'},thinking:{id:'high'}});
    const wrongProvider={...catalog,models:[models[0]!,{...models[1]!,provider:'claude' as const}]};
    expect(selectPaseoAutomaticConfiguration(task,before,wrongProvider)).toMatchObject({model:{id:'gpt-6.2-sol'},thinking:{id:'high'}});
    expect(selectPaseoAutomaticConfiguration(task,{...before,effort:'max'},catalog)).toBeNull();
    expect(selectPaseoAutomaticConfiguration('/command',before,catalog)).toBeNull();
    expect(selectPaseoAutomaticConfiguration(task,before,{...catalog,models:[models[0]!,models[0]!]})).toBeNull();
  });

  test('checks each real choice and the persisted setting before allowing type',async()=>{
    const fixture=pickerFixture();
    expect(await fixture.apply()).toEqual({selection:{model:'GPT-6.2 Astra',effort:'high',previousModel:'GPT-6.2 Sol',previousEffort:'low'},
      expected:{model:'gpt-6.2-astra',effort:'high'}});
    expect(fixture.presses).toEqual(['preset','focus']);
  });

  test('waits for the displayed setting after the daemon saves it without pressing the preset again',async()=>{
    const fixture=pickerFixture(undefined,1);
    expect((await fixture.apply())?.selection).toMatchObject({model:'GPT-6.2 Astra',effort:'high'});
    expect(fixture.presses).toEqual(['preset','focus']);
  });

  test('another exact conversation prevents typing once the settings control was pressed',async()=>{
    const fixture=pickerFixture('agent');
    await expect(fixture.apply()).rejects.toThrow('Paseo');
    expect(fixture.presses).toEqual(['preset']);
  });

  test('the same conversation ID on a different server prevents the next action',async()=>{
    const fixture=pickerFixture('server');
    await expect(fixture.apply()).rejects.toThrow('Paseo');
    expect(fixture.presses).toEqual(['preset']);
  });
});
