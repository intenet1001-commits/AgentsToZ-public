import {realpathSync} from 'node:fs';
import {createPaseoClient,type PaseoAgentTimelineEvent,type PaseoApi} from '@getpaseo/client';
import type {LiveDesktopTurn} from './liveDesktopComposer';
import {paseoLoopbackEndpoint,readPaseoLocalServerId,type PaseoLiveSession} from './livePaseoDesktop';
import {isLinkedPaseoWorkspace} from './livePaseoRemote';
import {applyPaseoAutomaticConfiguration,readPaseoComposerConfiguration,selectPaseoAutomaticConfiguration} from './livePaseoConfiguration';

const MAX_WATCHES=8;
const CONNECT_MS=4_000;
const OBSERVE_MS=10*60_000;
let watches=0;

export interface LivePaseoTurn extends LiveDesktopTurn {
  planConfiguration():Promise<ReturnType<typeof selectPaseoAutomaticConfiguration>>;
  readConfiguration():Promise<{model:string;effort:string}|null>;
}
interface PaseoTurnOptions {
  createClient?:typeof createPaseoClient;
  automatic?:()=>boolean;
}

/** Subscribe before the scoped macOS input. The SDK only reads events for the same daemon, project and agent. */
export async function bindLivePaseoTurn(home:string,target:PaseoLiveSession,text:string,options:PaseoTurnOptions={}):Promise<LivePaseoTurn|null>{
  const url=paseoLoopbackEndpoint(home),linked=target.paseo.linked;
  const localServerId=readPaseoLocalServerId(home);
  if(!url||!localServerId||watches>=MAX_WATCHES||!linked&&target.paseo.serverId!==localServerId)return null;
  const client=(options.createClient??createPaseoClient)({url,connectTimeoutMs:CONNECT_MS,reconnect:{enabled:false}});
  let peer:PaseoApi=client;
  watches++;
  let stopSubscription:(()=>void)|undefined,lease:ReturnType<typeof setTimeout>|undefined;
  let closed=false,armed=false,unsafe=false,accepted=false,completed=false;
  let startedTurnId:string|undefined,turnId:string|undefined,output='';
  let originalMessage:{messageId:string;clientMessageId:string}|undefined;
  let changed:(()=>void)|undefined;
  const close=()=>{
    if(closed)return;
    closed=true;watches--;
    if(lease)clearTimeout(lease);
    stopSubscription?.();
    if(peer!==client)void peer.dispose().catch(()=>{});
    void client.close().catch(()=>{});
  };
  const stopUnconfirmed=()=>{unsafe=true;changed?.();close();};
  const routeStillOwned=async()=>readPaseoLocalServerId(home)===localServerId
    &&(!linked||await isLinkedPaseoWorkspace(client,target,localServerId));
  const idleAgent=async()=>{
    const agent=peer.agents.ref(target.paseo.agentId);
    const current=(await agent.refresh())?.agent;
    if(closed||unsafe||agent.address.serverId!==target.paseo.serverId||current?.id!==target.paseo.agentId
      ||current.provider!==target.paseo.provider||!current.cwd||current.internal||current.background||current.providerUnavailable
      ||(linked?current.workspaceId!==linked.workspaceId||current.cwd!==target.cwd:realpathSync(current.cwd)!==realpathSync(target.cwd))
      ||(current.status!=='idle'&&current.status!=='closed')||current.archivedAt||current.pendingPermissions?.length)throw Error('Paseo conversation was not idle or its identity changed.');
    return {agent,current};
  };
  const linkedWorkspaceStillMatches=async()=>{
    if(!linked)return true;
    const workspace=await peer.workspaces.ref(linked.workspaceId).refresh();
    return !closed&&!unsafe&&workspace?.id===linked.workspaceId&&workspace.workspaceDirectory===target.cwd
      &&!workspace.background&&!workspace.archivingAt;
  };
  const configuration=(current:Awaited<ReturnType<typeof idleAgent>>['current'])=>{
    const effort=current.thinkingOptionId??current.effectiveThinkingOptionId;
    return current.model&&effort?{model:current.model,effort}:null;
  };
  const consume=({agentId,event}:PaseoAgentTimelineEvent)=>{
    if(closed||agentId!==target.paseo.agentId)return;
    if(['error','replacement','subscription_restored'].includes(event.type)){stopUnconfirmed();return;}
    if(event.type==='turn_started'){
      if(!armed||startedTurnId&&startedTurnId!==event.turnId){stopUnconfirmed();return;}
      startedTurnId=event.turnId;
      if(accepted&&!turnId)turnId=event.turnId;
    }
    if(event.type==='timeline'){
      const item=event.item;
      if(item.type==='user_message'){
        if(originalMessage&&item.text===text&&item.messageId===originalMessage.messageId
          &&item.clientMessageId===originalMessage.clientMessageId&&(!event.turnId||event.turnId===turnId))return;
        if(!armed||accepted||item.text!==text||!item.clientMessageId||!item.messageId
          ||(startedTurnId&&event.turnId&&startedTurnId!==event.turnId)){stopUnconfirmed();return;}
        originalMessage={messageId:item.messageId,clientMessageId:item.clientMessageId};
        accepted=true;turnId=event.turnId??startedTurnId;
        changed?.();
      }else if(item.type==='assistant_message'&&accepted&&turnId&&event.turnId===turnId){
        output=(output+item.text).slice(-16_000);
        changed?.();
      }
    }
    if((event.type==='turn_completed'||event.type==='turn_failed'||event.type==='turn_canceled')&&accepted){
      if(!turnId||event.turnId!==turnId){stopUnconfirmed();return;}
      if(event.type!=='turn_completed'){stopUnconfirmed();return;}
      completed=true;changed?.();close();
    }
  };

  let setupTimer:ReturnType<typeof setTimeout>|undefined;
  try{
    const deadline=new Promise<never>((_resolve,reject)=>{setupTimer=setTimeout(()=>reject(Error('Paseo receipt was not ready.')),CONNECT_MS);});
    await Promise.race([deadline,(async()=>{
      await client.connect();
      if(!await routeStillOwned())throw Error('Paseo host binding changed.');
      if(linked){
        const remote=await client.hosts.client(target.paseo.serverId);
        if(closed){void remote.dispose().catch(()=>{});return;}
        peer=remote;
      }
      const [workspaceMatches,{agent}]=await Promise.all([linkedWorkspaceStillMatches(),idleAgent()]);
      if(!workspaceMatches||closed||unsafe)throw Error('Paseo workspace changed.');
      const subscription=agent.timeline.subscribe(consume);
      stopSubscription=subscription;
      await subscription.ready;
    })()]);
    if(closed)return null;
    lease=setTimeout(stopUnconfirmed,OBSERVE_MS);lease.unref?.();
    let selected:Awaited<ReturnType<typeof applyPaseoAutomaticConfiguration>>=null;
    const turn:LivePaseoTurn={
      verifyBinding:async()=>{
        let timer:ReturnType<typeof setTimeout>|undefined;
        try{
          const deadline=new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),1200);});
          return await Promise.race([deadline,(async()=>{
            if(!await routeStillOwned())return false;
            const [workspaceMatches]=await Promise.all([linkedWorkspaceStillMatches(),idleAgent()]);
            return workspaceMatches&&!closed&&!unsafe;
          })()]);
        }catch{return false;}
        finally{if(timer)clearTimeout(timer);}
      },
      configure:async(scope,process,requestId,active)=>{
        if(!options.automatic?.())return null;
        selected=await applyPaseoAutomaticConfiguration({scope,turn,serverId:target.paseo.serverId,agentId:target.paseo.agentId,process,requestId,
          allowed:()=>active()&&options.automatic?.()===true&&!closed&&!unsafe,wait:ms=>Bun.sleep(ms)});
        return selected?.selection??null;
      },
      verifyConfiguration:async()=>{
        if(!selected||!options.automatic?.())return false;
        const current=await readPaseoComposerConfiguration(turn);
        return current?.model===selected.expected.model&&current.effort===selected.expected.effort;
      },
      planConfiguration:async()=>{
        const {current}=await idleAgent(),before=configuration(current);
        if(!before)return null;
        const catalog=await peer.providers.listModels(current.provider,{cwd:current.cwd});
        if(closed||unsafe||catalog.provider!==current.provider)return null;
        return selectPaseoAutomaticConfiguration(text,before,catalog);
      },
      readConfiguration:async()=>configuration((await idleAgent()).current),
      beginSubmission:()=>{
        if(closed||unsafe||client.getConnectionState().status!=='connected')throw Error('Paseo의 원래 대화 기록을 다시 확인하세요.');
        armed=true;
      },
      dispose:close,
      read:()=>({accepted,completed,output,...(unsafe||!completed&&client.getConnectionState().status!=='connected'?{unavailable:true as const}:{})}),
      watchReceipt:notify=>{
        changed=notify;
        return ()=>{changed=undefined;close();};
      },
    };
    return turn;
  }catch{close();return null;}
  finally{if(setupTimer)clearTimeout(setupTimer);}
}
