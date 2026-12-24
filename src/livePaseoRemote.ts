import {realpathSync} from 'node:fs';
import {isAbsolute,win32} from 'node:path';
import {createPaseoApi,createPaseoClient,type HostDirectory,type HostSummary,type PaseoApi,type PaseoClient} from '@getpaseo/client';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import {createHostChannelTransport} from '@getpaseo/client/internal/hosts';
import {randomUUID} from 'node:crypto';
import type {SessionEffect} from './managedSessionControl';
import {
  PASEO_AGENT_ID,PASEO_OPTION_ID,PASEO_SERVER_ID,paseoLiveOpenUrl,paseoLoopbackEndpoint,readPaseoLocalServerId,type PaseoLiveSession,
} from './livePaseoDesktop';
import {PASEO_WORKSPACE_ID,type PaseoLaunchRoute} from './paseoLaunchProtocol';
import {redactAgentOutput} from './agentOutputPrivacy';

const LINK_KEY='agentstoz.workspaces';
const TARGET_ID=/^[A-Za-z0-9_-]{8,128}$/;
const LIST_LIMIT=64;
const MAX_HOSTS=4;
const MAX_HOST_DIRECTORY=128;
const MAX_MAPPINGS=24;
const HORIZON=24*60*60_000;
const RUNNING=3*60_000;
const LIST_MS=1_200;

function mapping(host:HostSummary){
  const value=host.metadata[LINK_KEY];
  if(!value||value.length>4096)return new Map<string,string>();
  try{
    const parsed:unknown=JSON.parse(value);
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return new Map<string,string>();
    const entries=Object.entries(parsed);
    if(entries.length>MAX_MAPPINGS||entries.some(([id,target])=>!PASEO_WORKSPACE_ID.test(id)||typeof target!=='string'||!TARGET_ID.test(target)))return new Map<string,string>();
    return new Map(entries as [string,string][]);
  }catch{return new Map<string,string>();}
}

export function linkedPaseoRoutes(directory:HostDirectory,localServerId:string,targetId:string) {
  if(directory.self.serverId!==localServerId||directory.hosts.length>MAX_HOST_DIRECTORY)return [];
  return directory.hosts.flatMap(host=>{
    const serverId=host.serverId;
    if(!serverId||!singleHost(directory,serverId,host.registrationId))return [];
    return [...mapping(host)].flatMap(([workspaceId,target])=>target===targetId?[{
      serverId,registrationId:host.registrationId,workspaceId,
      name:host.label?.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,80)||serverId,
    }]:[]);
  });
}

export function hasLinkedPaseoRoute(directory:HostDirectory,localServerId:string,targetId:string,route:PaseoLaunchRoute) {
  if(directory.self.serverId!==localServerId||directory.hosts.length>MAX_HOST_DIRECTORY)return false;
  const host=singleHost(directory,route.serverId,route.registrationId);
  return !!host&&mapping(host).get(route.workspaceId)===targetId;
}

function singleHost(directory:HostDirectory,serverId:string,registrationId:string):HostSummary|null {
  if(!PASEO_SERVER_ID.test(serverId)||directory.self.serverId===serverId)return null;
  const routes=directory.hosts.filter(host=>host.enabled&&host.serverId===serverId);
  const route=routes.length===1?routes[0]:undefined;
  return route?.registrationId===registrationId&&route.status==='online'?route:null;
}

/** Resolve the approval in the local Paseo daemon's own host directory. The SSH address and
 * credentials stay with Paseo. A second active route for the same server is ambiguous. */
export async function isLinkedPaseoWorkspace(root:Pick<PaseoApi,'hosts'>,session:PaseoLiveSession,localServerId:string):Promise<boolean> {
  const linked=session.paseo.linked;
  if(!linked)return false;
  return hasLinkedPaseoRoute(await root.hosts.list(),localServerId,linked.targetId,{
    serverId:session.paseo.serverId,...linked,
  });
}

/** The SDK's high-level handle has no interrupt. Use its native cancel request on the same verified host channel. */
export async function interruptPaseoLiveTurn(home:string,session:PaseoLiveSession,targetId:string,allowed:()=>boolean):Promise<SessionEffect> {
  const url=paseoLoopbackEndpoint(home),self=readPaseoLocalServerId(home);
  const {linked,serverId,agentId,provider}=session.paseo;
  if(!url||!self||!allowed()||!paseoLiveOpenUrl(home,session)||(linked?linked.targetId!==targetId:serverId!==self))return 'not-sent';
  const scopeId=randomUUID();
  const root=new DaemonClient({url,clientId:scopeId,clientType:'mcp',connectTimeoutMs:3000,reconnect:{enabled:false}});
  let remote:DaemonClient|undefined,routeId:string|undefined,closed=false,writing=false,timer:ReturnType<typeof setTimeout>|undefined;
  const rootApi=createPaseoApi(root);
  const active=()=>!closed&&allowed()&&readPaseoLocalServerId(home)===self&&root.getLastServerInfoMessage()?.serverId===self;
  const linkedRoute=()=>linked?isLinkedPaseoWorkspace(rootApi,session,self):Promise.resolve(!!paseoLiveOpenUrl(home,session));
  const run=async():Promise<SessionEffect>=>{
    await root.connect();
    if(!active()||!await linkedRoute()||!active())return 'not-sent';
    if(linked){
      routeId=await root.openHostRoute(serverId,scopeId);
      if(!active()){root.closeHostRoute(routeId);return 'not-sent';}
      remote=new DaemonClient({url:'ws://routed-host/ws',clientId:scopeId,connectTimeoutMs:3000,reconnect:{enabled:false},
        transportFactory:createHostChannelTransport(root,serverId,scopeId,routeId)});
      await remote.connect();
    }
    const peer=remote??root,api=remote?createPaseoApi(remote):rootApi;
    try{
      const handle=api.agents.ref(agentId);
      const refresh=async()=>{
        const [result,space]=await Promise.all([handle.refresh(),linked?api.workspaces.ref(linked.workspaceId).refresh():null]);
        const agent=result?.agent;
        if(!active()||peer.getLastServerInfoMessage()?.serverId!==serverId||handle.address.serverId!==serverId||agent?.id!==agentId
          ||agent.provider!==provider||agent.internal||agent.background||agent.archivedAt||agent.providerUnavailable||agent.status!=='running'
          ||agent.pendingPermissions?.length||!agent.activeTurn?.turnId)return null;
        if(linked)return space?.id===linked.workspaceId&&space.workspaceDirectory===session.cwd&&!space.background&&!space.archivingAt
          &&agent.workspaceId===linked.workspaceId&&agent.cwd===session.cwd?agent.activeTurn.turnId:null;
        return isAbsolute(agent.cwd)&&realpathSync(agent.cwd)===realpathSync(session.cwd)?agent.activeTurn.turnId:null;
      };
      const turn=await refresh();
      if(!turn||!await linkedRoute()||await refresh()!==turn||!active()||!peer.isConnected)return 'not-sent';
      writing=true;
      await peer.cancelAgent(agentId);
      return 'interrupt-requested';
    }finally{if(remote)void api.dispose().catch(()=>{});}
  };
  try{
    return await Promise.race([run(),new Promise<SessionEffect>(resolve=>{
      timer=setTimeout(()=>{closed=true;resolve(writing?'unknown':'not-sent');},8500);
    })]);
  }catch{return writing?'unknown':'not-sent';}
  finally{
    closed=true;clearTimeout(timer);
    if(remote)void remote.close().catch(()=>{});
    if(routeId&&root.isConnected)root.closeHostRoute(routeId);
    void rootApi.dispose().catch(()=>{});
    void root.close().catch(()=>{});
  }
}

/** Match the agent's exact registered remote workspace before projecting it into a local project. */
async function listHost(peer:PaseoApi,host:HostSummary,links:ReadonlyMap<string,string>,now:number):Promise<PaseoLiveSession[]> {
  const [views,rows]=await Promise.all([
    peer.workspaces.list({page:{limit:LIST_LIMIT}}),
    peer.agents.list({filter:{includeArchived:false,includeBackground:false,includeInternal:false},page:{limit:LIST_LIMIT}}),
  ]);
  const spaces=new Map<string,string|null>();
  for(const row of views.entries){
    if(!links.has(row.id)||row.background||row.archivingAt)continue;
    spaces.set(row.id,spaces.has(row.id)?null:row.workspaceDirectory);
  }
  const serverId=host.serverId;
  if(!serverId)return [];
  const seen=new Map<string,PaseoLiveSession|null>();
  for(const {agent} of rows.entries){
    if(!PASEO_AGENT_ID.test(agent.id))continue;
    if(seen.has(agent.id)){seen.set(agent.id,null);continue;}
    seen.set(agent.id,null);
    const workspaceId=agent.workspaceId;
    const targetId=workspaceId?links.get(workspaceId):null;
    if(!workspaceId||!targetId||spaces.get(workspaceId)!==agent.cwd
      ||(!isAbsolute(agent.cwd)&&!win32.isAbsolute(agent.cwd))
      ||agent.internal||agent.background||agent.archivedAt||agent.providerUnavailable||!PASEO_OPTION_ID.test(agent.provider))continue;
    const ageMs=now-Date.parse(agent.updatedAt);
    if(!Number.isFinite(ageMs)||ageMs<0||ageMs>=HORIZON)continue;
    const status=agent.pendingPermissions?.length||agent.attentionReason==='permission'||agent.status==='error'?'needs-answer'
      :(agent.status==='running'||agent.status==='initializing')&&ageMs<RUNNING?'working':'idle';
    const model=agent.model&&PASEO_OPTION_ID.test(agent.model)?agent.model:null;
    const effort=agent.thinkingOptionId??agent.effectiveThinkingOptionId;
    const configuration=model&&effort&&PASEO_OPTION_ID.test(effort)?{model,effort}:null;
    seen.set(agent.id,{sourceAgent:'paseo',sessionId:`${serverId}:${agent.id}`,cwd:agent.cwd,
      threadTitle:`Paseo · ${agent.title?.trim()||agent.provider}`,modelId:model,modelName:null,
      windowSize:null,usedPercent:null,remainingPercent:null,usedTokens:null,costUsd:null,
      ageMs,state:status==='working'?'active':'idle',clientLabel:'Paseo',surfaceKind:'desktop-app',surfaceLabel:'Paseo',
      surfaceDetail:host.label?.trim().slice(0,80)||'SSH',paseo:{serverId,agentId:agent.id,provider:agent.provider,status,
        linked:{registrationId:host.registrationId,workspaceId,targetId,configuration}}});
  }
  return [...seen.values()].filter((row):row is PaseoLiveSession=>row!==null);
}

/** The phone's normal project grants are applied after this read. Offline and unlinked
 * Paseo hosts leave the live list usable, without waking or starting an agent. */
export async function readLinkedPaseoLiveSessions(
  home:string,targets:ReadonlySet<string>,now=Date.now(),createClient=createPaseoClient,
):Promise<PaseoLiveSession[]> {
  if(!targets.size)return [];
  const url=paseoLoopbackEndpoint(home),self=readPaseoLocalServerId(home);
  if(!url||!self)return [];
  const root=createClient({url,connectTimeoutMs:LIST_MS,reconnect:{enabled:false}});
  const rows:PaseoLiveSession[]=[];
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    await Promise.race([
      (async()=>{
        await root.connect();
        const directory=await root.hosts.list();
        if(directory.self.serverId!==self||directory.hosts.length>MAX_HOST_DIRECTORY)return;
        const linked=directory.hosts.flatMap(host=>{
          if(!host.serverId||!singleHost(directory,host.serverId,host.registrationId))return [];
          const links=new Map([...mapping(host)].filter(([,targetId])=>targets.has(targetId)));
          return links.size?[{host,serverId:host.serverId,links}]:[];
        }).slice(0,MAX_HOSTS);
        await Promise.allSettled(linked.map(async({host,serverId,links})=>{
          const peer=await root.hosts.client(serverId);
          try{rows.push(...await listHost(peer,host,links,now));}
          finally{await peer.dispose();}
        }));
      })(),
      new Promise<void>(resolve=>{timer=setTimeout(resolve,LIST_MS);}),
    ]);
    return rows.sort((a,b)=>a.ageMs-b.ageMs||a.sessionId.localeCompare(b.sessionId)).slice(0,LIST_LIMIT);
  }catch{return [];}
  finally{if(timer)clearTimeout(timer);void root.close().catch(()=>{});}
}

export type PaseoLiveReply =
  | {state:'completed';output:string}
  | {state:'working'|'idle'|'needs-attention'|'failed'|'unconfirmed'|'unavailable'};

/** An existing local or linked conversation's latest reply, with no window activation or input. */
export async function readPaseoLiveReply(
  home:string,session:PaseoLiveSession,targetId:string,allowed:()=>boolean,createClient=createPaseoClient,
  statusOnly=false,
):Promise<PaseoLiveReply|null>{
  const {linked,serverId,agentId,provider}=session.paseo;
  const url=paseoLoopbackEndpoint(home),self=readPaseoLocalServerId(home);
  if(!url||!self||!allowed()||!paseoLiveOpenUrl(home,session)
    ||(linked?linked.targetId!==targetId:serverId!==self))return null;
  const root=createClient({url,connectTimeoutMs:4000,reconnect:{enabled:false}});
  let peer:PaseoApi=root,closed=false,timer:ReturnType<typeof setTimeout>|undefined;
  const active=()=>!closed&&allowed();
  const route=async()=>active()&&readPaseoLocalServerId(home)===self
    &&(linked?await isLinkedPaseoWorkspace(root,session,self):!!paseoLiveOpenUrl(home,session))&&active();
  const run=async():Promise<PaseoLiveReply|null>=>{
    await root.connect();
    if(!await route())return null;
    if(linked){
      const remote=await root.hosts.client(serverId);
      if(!active()){void remote.dispose().catch(()=>{});return null;}
      peer=remote;
    }
    const workspace=linked?peer.workspaces.ref(linked.workspaceId):null;
    const handle=peer.agents.ref(agentId);
    const refresh=async()=>{
      const [space,result]=await Promise.all([workspace?.refresh(),handle.refresh()]);
      const agent=result?.agent;
      if(!active()||handle.id!==agentId||handle.address.serverId!==serverId||agent?.id!==agentId
        ||agent.provider!==provider||agent.internal||agent.background||agent.archivedAt||agent.providerUnavailable)return null;
      if(linked)return space?.id===linked.workspaceId&&space.workspaceDirectory===session.cwd&&!space.background&&!space.archivingAt
        &&agent.workspaceId===linked.workspaceId&&agent.cwd===session.cwd?agent:null;
      return isAbsolute(agent.cwd)&&realpathSync(agent.cwd)===realpathSync(session.cwd)?agent:null;
    };
    const observed=await refresh();
    if(!observed||!await route())return null;
    if(observed.pendingPermissions?.length||observed.attentionReason==='permission')return {state:'needs-attention'};
    if(observed.status==='error')return {state:'failed'};
    if(observed.status==='running'||observed.status==='initializing')return {state:'working'};
    if(statusOnly)return {state:observed.status==='idle'?'idle':'unavailable'};
    if(observed.status!=='idle'&&observed.status!=='closed')return {state:'unconfirmed'};
    const {updatedAt,status}=observed;
    const completion=await handle.waitForFinish(1200);
    const history=await handle.timeline.refetch({direction:'tail',projection:'projected',limit:48});
    const latest=await refresh();
    if(!latest||!await route())return null;
    if(latest.updatedAt!==updatedAt||latest.status!==status||latest.workspaceId!==observed.workspaceId
      ||latest.pendingPermissions?.length||latest.attentionReason==='permission')return {state:'unconfirmed'};
    if(history.agentId!==agentId||history.error||history.gap||history.staleCursor||history.hasNewer)return {state:'unconfirmed'};
    const prompt=history.entries.findLast(entry=>entry.item.type==='user_message');
    if(!prompt?.turnId)return {state:'unconfirmed'};
    const reply=history.entries.findLast(entry=>entry.turnId===prompt.turnId
      &&entry.seqStart>prompt.seqEnd&&entry.item.type==='assistant_message'&&entry.item.text.trim());
    if(completion.status!=='idle'||reply?.item.type!=='assistant_message'||completion.lastMessage?.trim()!==reply.item.text.trim()
      ||history.entries.some(entry=>entry.seqStart>prompt.seqEnd&&entry.turnId&&entry.turnId!==prompt.turnId))return {state:'unconfirmed'};
    const output=redactAgentOutput(reply.item.text).trim().slice(-8000);
    return output?{state:'completed',output}:{state:'unconfirmed'};
  };
  try{
    return await Promise.race([run(),new Promise<null>(resolve=>{
      timer=setTimeout(()=>{closed=true;resolve(null);},7000);
    })]);
  }catch{return null;}
  finally{
    closed=true;clearTimeout(timer);
    if(peer!==root)void peer.dispose().catch(()=>{});
    void root.close().catch(()=>{});
  }
}
