import {describe,expect,test} from 'bun:test';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PaseoAgentTimelineEvent,PaseoClient} from '@getpaseo/client';
import {bindLivePaseoTurn} from '../src/livePaseoTurn';
import type {PaseoLiveSession} from '../src/livePaseoDesktop';

const agentId='3ee8b689-1893-43e3-bdcb-d2b43494ca92';
const serverId='srv_receipt_fixture';
const text='Confirm the scoped Paseo message';
const user={type:'user_message',text,messageId:'user-1',clientMessageId:'client-1'};

function fixture(endpoint='127.0.0.1:50500',server=serverId){
  const home=realpathSync(mkdtempSync(join(tmpdir(),'atz-paseo-turn-')));
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:endpoint}}));
  writeFileSync(join(home,'server-id'),serverId);
  const target={cwd:home,paseo:{agentId,serverId,provider:'codex'}} as PaseoLiveSession;
  let onEvent:((event:PaseoAgentTimelineEvent)=>void)|undefined,released=0,connected=false,connections=0;
  const client={
    async connect(){connected=true;connections++;},
    async close(){connected=false;},
    getConnectionState:()=>({status:connected?'connected':'disconnected'}),
    agents:{ref:()=>({
      address:{serverId:server,agentId},
      refresh:async()=>({agent:{id:agentId,provider:'codex',cwd:home,status:'idle',pendingPermissions:[]}}),
      timeline:{subscribe(handler:typeof onEvent){
        onEvent=handler;
        return Object.assign(()=>{released++;},{ready:Promise.resolve()});
      }},
    })},
  } as unknown as PaseoClient;
  return {home,target,client,connections:()=>connections,released:()=>released,
    event(event:Record<string,unknown>,from=agentId){onEvent?.({agentId:from,event} as PaseoAgentTimelineEvent);},
    close(){rmSync(home,{recursive:true,force:true});}};
}

describe('Paseo Live receipts',()=>{
  test('an SSH turn reads the exact workspace through the local daemon and checks the mapping before input',async()=>{
    const f=fixture();
    const selfServer='srv_local_anchor',workspaceId='wks_same_workspace',targetId='project-bound';
    const cwd='/ssh-only/checkout';
    writeFileSync(join(f.home,'server-id'),selfServer);
    const target:PaseoLiveSession={...f.target,sessionId:`${serverId}:${agentId}`,cwd,
      paseo:{serverId,agentId,provider:'codex',status:'idle',
        linked:{registrationId:'reg_ssh',workspaceId,targetId,configuration:null}}};
    const route={serverId,registrationId:'reg_ssh',enabled:true,status:'online',
      metadata:{'agentstoz.workspaces':JSON.stringify({[workspaceId]:targetId})}};
    const originalAgent=f.client.agents.ref(agentId);
    let opens=0,disposes=0,workspaceReads=0,agentReads=0;
    let pair=Promise.withResolvers<void>();
    const waitForBoth=()=>{
      const pending=pair;
      if(workspaceReads===agentReads){pending.resolve();pair=Promise.withResolvers<void>();}
      return pending.promise;
    };
    const root=Object.assign(f.client,{hosts:{
      list:async()=>({self:{serverId:selfServer},hosts:[route]}),
      client:async(id:string)=>{
        expect(id).toBe(serverId);opens++;
        return {dispose:async()=>{disposes++;},workspaces:{ref:()=>({refresh:async()=>{
          workspaceReads++;await waitForBoth();return {id:workspaceId,workspaceDirectory:cwd};
        }})},agents:{ref:()=>({...originalAgent,refresh:async()=>{
          agentReads++;await waitForBoth();return {agent:{id:agentId,workspaceId,cwd,provider:'codex',status:'idle',pendingPermissions:[]}};
        }})}};
      },
    }}) as PaseoClient;
    const turn=await bindLivePaseoTurn(f.home,target,text,{createClient:()=>root});
    try{
      expect(await turn?.verifyBinding?.()).toBe(true);
      route.metadata['agentstoz.workspaces']=JSON.stringify({[workspaceId]:'project-other'});
      expect(await turn?.verifyBinding?.()).toBe(false);
      expect(opens).toBe(1);
      expect([workspaceReads,agentReads]).toEqual([2,2]);
    }finally{turn?.dispose?.();f.close();}
    expect(disposes).toBe(1);
  });

  test('matches the real composer message and waits for its own turn completion',async()=>{
    const f=fixture();
    const turn=await bindLivePaseoTurn(f.home,f.target,text,{createClient:()=>f.client});
    try{
      expect(turn?.read()).toEqual({accepted:false,completed:false,output:''});
      turn!.beginSubmission!();
      f.event({type:'timeline',turnId:'one',item:user},'other-agent');
      expect(turn?.read().accepted).toBe(false);
      f.event({type:'timeline',turnId:'one',item:user});
      expect(turn?.read().accepted).toBe(true);
      f.event({type:'timeline',turnId:'one',item:user});
      expect(turn?.read()).toEqual({accepted:true,completed:false,output:''});
      f.event({type:'timeline',turnId:'other',item:{type:'assistant_message',text:'Another turn'}});
      f.event({type:'timeline',turnId:'one',item:{type:'assistant_message',text:'Done'}});
      expect(turn?.read()).toEqual({accepted:true,completed:false,output:'Done'});
      f.event({type:'turn_completed',turnId:'one'});
      expect(turn?.read()).toEqual({accepted:true,completed:true,output:'Done'});
      expect(f.released()).toBe(1);
    }finally{turn?.dispose?.();f.close();}
  });

  test('an intervening message blocks the original Send, and a different completion never settles a receipt',async()=>{
    const f=fixture();
    const turn=await bindLivePaseoTurn(f.home,f.target,text,{createClient:()=>f.client});
    try{
      f.event({type:'timeline',turnId:'other',item:{...user,text:'another operator'}});
      expect(()=>turn?.beginSubmission?.()).toThrow('Paseo');
      expect(turn?.read()).toMatchObject({accepted:false,unavailable:true});
      const next=await bindLivePaseoTurn(f.home,f.target,text,{createClient:()=>f.client});
      try{
        next!.beginSubmission!();
        f.event({type:'timeline',item:user,turnId:'one'});
        f.event({type:'turn_completed',turnId:'other'});
        expect(next?.read()).toMatchObject({accepted:true,completed:false,unavailable:true});
      }finally{next?.dispose?.();}
    }finally{turn?.dispose?.();f.close();}
  });

  test('a local Paseo receipt rejects a changed host before sending',async()=>{
    const f=fixture();
    const turn=await bindLivePaseoTurn(f.home,f.target,text,{createClient:()=>f.client});
    try{
      expect(await turn?.verifyBinding?.()).toBe(true);
      writeFileSync(join(f.home,'server-id'),'srv_replaced');
      expect(await turn?.verifyBinding?.()).toBe(false);
    }finally{turn?.dispose?.();f.close();}
  });

  test('refuses remote endpoints and a local daemon with a different host identity',async()=>{
    const remote=fixture('10.0.0.10:50500'),wrong=fixture(undefined,'srv_wrong_host');
    try{
      expect(await bindLivePaseoTurn(remote.home,remote.target,text,{createClient:()=>remote.client})).toBeNull();
      expect(remote.connections()).toBe(0);
      expect(await bindLivePaseoTurn(wrong.home,wrong.target,text,{createClient:()=>wrong.client})).toBeNull();
      expect(wrong.connections()).toBe(1);
      expect(wrong.client.getConnectionState().status).toBe('disconnected');
    }finally{remote.close();wrong.close();}
  });
});
