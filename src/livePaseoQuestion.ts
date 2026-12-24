import {realpathSync} from 'node:fs';
import {createPaseoClient,type PaseoApi} from '@getpaseo/client';
import {paseoLiveOpenUrl,paseoLoopbackEndpoint,readPaseoLocalServerId,type PaseoLiveSession} from './livePaseoDesktop';
import {isLinkedPaseoWorkspace} from './livePaseoRemote';
import {paseoQuestionBinding,paseoQuestionChoice,paseoQuestionReceipt} from './paseoQuestionChoice';
import type {WorkroomConversationJournal} from './workroomConversationJournal';

export type LivePaseoQuestion={questionRef:string;questions:{question:string;options:string[]}[]};
export type LivePaseoQuestionInput={observe:true}|{questionRef:string;selections:number[]};
export type LivePaseoQuestionResult=LivePaseoQuestion|{state:'answered'|'answer-unconfirmed';completed:boolean}|null;

export async function livePaseoQuestion(
  deps:{home:string;journal:()=>WorkroomConversationJournal;createClient?:typeof createPaseoClient},
  target:PaseoLiveSession,targetId:string,input:LivePaseoQuestionInput,allowed:()=>boolean,
):Promise<LivePaseoQuestionResult>{
  const url=paseoLoopbackEndpoint(deps.home),self=readPaseoLocalServerId(deps.home);
  const {serverId,agentId,provider,linked}=target.paseo;
  if(!url||!self||!paseoLiveOpenUrl(deps.home,target)||!allowed()||
    (linked?linked.targetId!==targetId:serverId!==self))return null;
  const root=(deps.createClient??createPaseoClient)({url,connectTimeoutMs:4000,reconnect:{enabled:false}});
  let peer:PaseoApi=root,closed=false,timer:ReturnType<typeof setTimeout>|undefined;
  const active=()=>!closed&&allowed();
  const route=async()=>{
    if(!active()||readPaseoLocalServerId(deps.home)!==self)return false;
    if(!linked)return !!paseoLiveOpenUrl(deps.home,target);
    if(!await isLinkedPaseoWorkspace(root,target,self)||!active())return false;
    if(peer===root)return true;
    const workspace=await peer.workspaces.ref(linked.workspaceId).refresh();
    return active()&&workspace?.id===linked.workspaceId&&workspace.workspaceDirectory===target.cwd
      &&!workspace.background&&!workspace.archivingAt;
  };
  const binding=paseoQuestionBinding({targetId,localServerId:self,serverId,cwd:target.cwd,
    registrationId:linked?.registrationId,workspaceId:linked?.workspaceId});
  const receipt=(confirmed:boolean):LivePaseoQuestionResult=>({state:confirmed?'answered':'answer-unconfirmed',completed:confirmed});
  let mayHaveWritten=false;
  const run=async():Promise<LivePaseoQuestionResult>=>{
    await root.connect();
    if(!await route())return null;
    if(linked){
      const remote=await root.hosts.client(serverId);
      if(!active()){void remote.dispose().catch(()=>{});return null;}
      peer=remote;
    }
    if(!await route())return null;
    const handle=peer.agents.ref(agentId);
    const refresh=async()=>{
      const agent=(await handle.refresh())?.agent;
      if(!active()||handle.id!==agentId||handle.address.serverId!==serverId||agent?.id!==agentId||
        agent.provider!==provider||agent.internal||agent.background||agent.archivedAt||agent.providerUnavailable||
        (linked?agent.workspaceId!==linked.workspaceId||agent.cwd!==target.cwd:realpathSync(agent.cwd)!==realpathSync(target.cwd)))return null;
      return agent;
    };
    const agent=await refresh();
    if(!agent||!await route())return null;
    const answer='observe' in input?null:paseoQuestionReceipt({store:deps.journal(),sessionId:agentId,targetId,binding,questionRef:input.questionRef,selections:input.selections});
    const previous=answer?.previous();
    if(previous!==undefined)return receipt(previous);
    const turnId=agent.activeTurn?.turnId;
    const question=turnId?paseoQuestionChoice(agent,turnId,serverId):null;
    if(!question||!turnId)return null;
    if(!answer)return {questionRef:question.questionRef,questions:question.questions};
    return receipt(await answer.answer(handle,agent,question,async()=>{
      const latest=await refresh();
      return !!latest&&await route()&&paseoQuestionChoice(latest,turnId,serverId)?.questionRef===question.questionRef;
    },async()=>!!await refresh()&&await route(),active,()=>{mayHaveWritten=true;}));
  };
  try{
    return await Promise.race([run(),new Promise<LivePaseoQuestionResult>(resolve=>{
      timer=setTimeout(()=>{closed=true;resolve(mayHaveWritten?receipt(false):null);},8000);
    })]);
  }finally{
    closed=true;clearTimeout(timer);
    if(peer!==root)void peer.dispose().catch(()=>{});
    void root.close().catch(()=>{});
  }
}
