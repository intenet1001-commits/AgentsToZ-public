import {randomUUID} from 'node:crypto';
import type {PaseoAgent} from '@getpaseo/client';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import {paseoLoopbackEndpoint,readPaseoLocalServerId,PASEO_AGENT_ID} from './livePaseoDesktop';
import {readPaseoEffortAgents} from './paseoEffortAgentDirectory';

type Tier = 'low' | 'medium' | 'high';
export type PaseoEffortProvider = 'claude' | 'codex';
export function isPaseoEffortProvider(provider: unknown): provider is PaseoEffortProvider {
  return provider === 'claude' || provider === 'codex';
}

export interface PaseoThinkingAgent {
  id: string;
  title: string;
  provider: string;
  model: string | null;
  cwd: string;
  status: string;
  activeTurn: boolean;
  archived: boolean;
  internal: boolean;
  background: boolean;
  sessionId: string | null;
  thinkingOptionId: string | null;
  effectiveThinkingOptionId: string | null;
}

interface PaseoThinkingTransport {
  serverId: string;
  canWrite: () => boolean;
  current: () => boolean;
  list: () => Promise<{agents: readonly PaseoThinkingAgent[]; complete: boolean}>;
  read: (agentId: string) => Promise<PaseoThinkingAgent | null>;
  models: (cwd: string, provider: PaseoEffortProvider) => Promise<readonly {id: string; label: string; levels: readonly string[]}[]>;
  set: (agentId: string, effort: Tier) => Promise<{type: string} | null>;
  applyPair?: (agentId: string, modelId: string, effort: Tier) => Promise<{type: string} | null>;
}

type Hold = 'daemon-unreadable' | 'target-unconfirmed' | 'provider-unconfirmed' | 'conversation-running'
  | 'option-unavailable' | 'preserved-current' | 'manual-change' | 'access-changed' | 'receipt-unavailable';
type Target = {title: string; effort: Tier; selfAgentId?: string; modelId?: string; provider?: PaseoEffortProvider};
type Authority = {
  active: () => boolean;
  authorize: () => Promise<boolean>;
  runtime: (agent: PaseoThinkingAgent) => Promise<{model: string; effort: string} | null>;
  previousOwnEffort: (agent: PaseoThinkingAgent, configured: string) => boolean;
  recordPending: (change: ReceiptBinding, previous: string) => boolean;
};
// Version-one receipts omitting provider were all Claude writes. Keep them readable after the upgrade.
export type ReceiptBinding = {serverId: string; agentId: string; sessionId: string; title: string; model: string; requested: Tier; requestedModel?: string; provider?: 'codex'};
export type PaseoThinkingOutcome =
  | {state: 'not-sent'; reason: Hold}
  | {state: 'confirmed'; change: ReceiptBinding; label: string; effective: string | null; write: boolean; appliesFrom: 'next-request'; notice?: string}
  | {state: 'unknown'; change: ReceiptBinding; partial?: true};

function isVisible(agent: PaseoThinkingAgent, title: string): boolean {
  return agent.title.trim() === title && !agent.archived && !agent.internal && !agent.background;
}
function sameConversation(agent: PaseoThinkingAgent | null, change: ReceiptBinding): agent is PaseoThinkingAgent {
  return !!agent && isVisible(agent, change.title) && agent.id === change.agentId
    && agent.sessionId === change.sessionId && agent.provider === (change.provider ?? 'claude');
}
function pairIsPartial(agent: PaseoThinkingAgent, change: ReceiptBinding, previousEffort?: string): boolean {
  return !!change.requestedModel && (
    agent.model === change.requestedModel && agent.thinkingOptionId !== change.requested
    || agent.model === change.model && agent.thinkingOptionId === change.requested
      && previousEffort !== undefined && previousEffort !== change.requested
  );
}
function turnHold(agent: PaseoThinkingAgent, self: boolean): Hold | null {
  if(self)return agent.status==='running'&&agent.activeTurn?null:'target-unconfirmed';
  if(agent.activeTurn||agent.status==='running')return 'conversation-running';
  return agent.status==='idle'?null:'target-unconfirmed';
}

export async function setPaseoThinkingForConversation(
  transport: PaseoThinkingTransport, target: Target, authority: Authority,
  deadlineMs = 6000,
): Promise<PaseoThinkingOutcome> {
  let possiblySent: ReceiptBinding | undefined;
  let stopped = false;
  let reading:Hold='daemon-unreadable';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hold = (reason: Hold): PaseoThinkingOutcome => ({state: 'not-sent', reason});
  const uncertain = (): PaseoThinkingOutcome => possiblySent ? {state: 'unknown', change: possiblySent} : hold(reading);
  const transact = async (): Promise<PaseoThinkingOutcome> => {
    if(!['low','medium','high'].includes(target.effort))return hold('option-unavailable');
    if (!authority.active()) return hold('access-changed');
    if (!transport.current()||!transport.canWrite()) return hold('daemon-unreadable');
    const title = target.title.trim();
    const listed = await transport.list();
    const matching = listed.agents.filter(agent => isVisible(agent,title));
    if (!title || !listed.complete || matching.length !== 1) return hold('target-unconfirmed');
    const agent = matching[0]!;
    const self = target.selfAgentId !== undefined;
    if (self && target.selfAgentId !== agent.id) return hold('target-unconfirmed');
    const provider = agent.provider;
    if (!isPaseoEffortProvider(provider) || (target.provider && target.provider !== provider)) return hold('provider-unconfirmed');
    if (!agent.model || !agent.sessionId || listed.agents.filter(row => row.provider === provider
      && row.sessionId === agent.sessionId && !row.archived && !row.internal && !row.background).length !== 1) return hold('target-unconfirmed');
    const requestedModel = target.modelId !== agent.model ? target.modelId : undefined;
    const applyPair=transport.applyPair;
    if(requestedModel && !applyPair)return hold('daemon-unreadable');
    const change: ReceiptBinding = {serverId:transport.serverId,agentId:agent.id,sessionId:agent.sessionId,title,model:agent.model,
      requested:target.effort,...(requestedModel?{requestedModel}:{}),...(provider === 'codex'?{provider}:{})};
    const listedHold=turnHold(agent,self);
    if(listedHold)return hold(listedHold);

    const expectedModel = requestedModel ?? change.model;
    const models = (await transport.models(agent.cwd, provider)).filter(row => row.id === expectedModel);
    const model = models.length === 1 ? models[0] : undefined;
    if (!model || !model.label.trim() || !model.levels.includes(target.effort)) return hold('option-unavailable');
    reading='target-unconfirmed';
    const lastRuntime = await authority.runtime(agent);
    if (!lastRuntime) return hold('target-unconfirmed');
    reading='access-changed';
    // A fresh grant check can await Control. Read the target afterward so a selection made during that wait survives.
    if (!await authority.authorize() || !authority.active()) return hold('access-changed');
    reading='daemon-unreadable';
    const current = await transport.read(agent.id);
    if (stopped || !transport.current()||!transport.canWrite()) return hold('daemon-unreadable');
    if (!sameConversation(current,change) || current.cwd !== agent.cwd) return hold('target-unconfirmed');
    if (current.model !== change.model) return hold('manual-change');
    const recheckHold=turnHold(current,self);
    if(recheckHold)return hold(recheckHold);
    const before = current.thinkingOptionId;
    if (!before || before !== agent.thinkingOptionId) return hold('manual-change');
    if (['xhigh','max','ultra'].includes(before)) return hold('preserved-current');
    if ((before !== lastRuntime.effort || current.model !== lastRuntime.model)
      && !authority.previousOwnEffort(current,before)) return hold('manual-change');
    if (!authority.active()) return hold('access-changed');
    const confirmed = {state:'confirmed' as const,change,label:model.label,effective:current.effectiveThinkingOptionId,
      appliesFrom:'next-request' as const};
    if (before === target.effort && !requestedModel) return {...confirmed,write:false};

    try{if(!authority.recordPending(change,before))return hold('receipt-unavailable');}
    catch{return hold('receipt-unavailable');}
    // A disconnect can happen after the daemon got this call. From this line, no caller may fall back or replay.
    possiblySent = change;
    let rejected = false;
    const notice = requestedModel && applyPair
      ? await applyPair(agent.id,requestedModel,target.effort).catch(()=>{rejected=true;return null;})
      : await transport.set(agent.id,target.effort);
    if(stopped||!transport.current())return uncertain();
    const after = await transport.read(agent.id);
    if (stopped || !transport.current() || !sameConversation(after,change)) return uncertain();
    if (pairIsPartial(after,change,before)) return {state:'unknown',change,partial:true};
    if (rejected || after.model !== expectedModel || after.thinkingOptionId !== target.effort) return uncertain();
    return {...confirmed,write:true,effective:after.effectiveThinkingOptionId,...(notice?.type ? {notice:notice.type} : {})};
  };
  try {
    return await Promise.race([transact(),new Promise<PaseoThinkingOutcome>(resolve => {
      timer=setTimeout(() => {stopped=true;resolve(uncertain());},deadlineMs);
    })]);
  } catch {
    return uncertain();
  } finally {
    stopped=true;
    clearTimeout(timer);
  }
}


function snapshot(agent: PaseoAgent): PaseoThinkingAgent {
  const handle = agent.persistence;
  const id = handle && (handle.provider === agent.provider || (handle.provider === undefined && agent.provider === 'claude'))
    ? handle.sessionId : null;
  return {id:agent.id,title:agent.title??'',provider:agent.provider,model:agent.model??null,cwd:agent.cwd,
    status:agent.status,activeTurn:!!agent.activeTurn,archived:!!agent.archivedAt,internal:!!agent.internal,background:!!agent.background,
    sessionId:typeof id==='string'?id:null,thinkingOptionId:agent.thinkingOptionId??null,effectiveThinkingOptionId:agent.effectiveThinkingOptionId??null};
}

export type PaseoReceiptReadback =
  | {state:'unavailable';reason:'daemon-unreadable'|'target-unconfirmed'}
  | {state:'partial';model:string|null;configured:string|null}
  | {state:'pending';configured:string|null}
  | {state:'observed';configured:Tier;effective:string|null};

type PaseoReceiptReader=Pick<PaseoThinkingTransport,'serverId'|'current'|'list'|'read'>;

/** Read the original target, with no setter or fallback in this path. */
export async function readPaseoThinkingReceipt(daemon:PaseoReceiptReader, receipt:ReceiptBinding&{previous?:string}):Promise<PaseoReceiptReadback>{
  const unavailable={state:'unavailable',reason:'daemon-unreadable'} as const;
  const changed={state:'unavailable',reason:'target-unconfirmed'} as const;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const read=async():Promise<PaseoReceiptReadback>=>{
    if(!daemon.current())return unavailable;
    if(daemon.serverId!==receipt.serverId)return changed;
    const {agents,complete}=await daemon.list();
    if(!complete)return changed;
    const candidates=agents.filter(a=>isVisible(a,receipt.title)||(a.provider===(receipt.provider??'claude')&&a.sessionId===receipt.sessionId));
    if(candidates.length!==1||!sameConversation(candidates[0]??null,receipt))return changed;
    const agent=await daemon.read(receipt.agentId);
    if(!daemon.current())return unavailable;
    if(!sameConversation(agent,receipt)||(agent.model!==receipt.model&&agent.model!==receipt.requestedModel))return changed;
    if(agent.model===(receipt.requestedModel??receipt.model)&&agent.thinkingOptionId===receipt.requested)
      return {state:'observed',configured:receipt.requested,effective:agent.effectiveThinkingOptionId};
    if(pairIsPartial(agent,receipt,receipt.previous))return {state:'partial',model:agent.model,configured:agent.thinkingOptionId};
    return {state:'pending',configured:agent.thinkingOptionId};
  };
  try{return await Promise.race([read(),new Promise<PaseoReceiptReadback>(resolve=>{timer=setTimeout(()=>resolve(unavailable),6000);})]);}
  catch{return unavailable;}
  finally{clearTimeout(timer);}
}

/** A connection to the single loopback daemon named by this Mac's Paseo data directory. */
async function withLocalPaseoThinkingTransport<T>(
  home:string, run:(transport:PaseoThinkingTransport)=>Promise<T>, unavailable:T,
):Promise<T>{
  const url=paseoLoopbackEndpoint(home),serverId=readPaseoLocalServerId(home);
  if(!url||!serverId)return unavailable;
  const root=new DaemonClient({url,clientId:randomUUID(),clientType:'mcp',connectTimeoutMs:3000,reconnect:{enabled:false}});
  const current=()=>root.isConnected&&root.getLastServerInfoMessage()?.serverId===serverId
    && readPaseoLocalServerId(home)===serverId&&paseoLoopbackEndpoint(home)===url;
  try{
    try{await root.connect();}catch{return unavailable;}
    if(!current())return unavailable;
    return await run({
      serverId,current,canWrite:()=>root.getLastServerInfoMessage()?.features?.providerOptionControls===true,
      async list(){
        const agents=await readPaseoEffortAgents(options=>root.fetchAgents(options),current);
        return {complete:agents!==null,agents:agents?.map(snapshot)??[]};
      },
      async read(id){
        const result=await root.fetchAgent(id);
        return result?.agent?snapshot(result.agent):null;
      },
      async models(cwd,provider){
        const result=await root.listProviderModels(provider,{cwd});
        return (result.models??[]).map(row=>({id:row.id,label:row.label,levels:(row.thinkingOptions??[]).map(level=>level.id)}));
      },
      set:(agentId,effort)=>{
        if(root.getLastServerInfoMessage()?.features?.providerOptionControls!==true)throw Error('Paseo provider option control is unavailable');
        return root.setAgentThinkingOption(agentId,effort);
      },
      ...(root.getLastServerInfoMessage()?.features?.agentConfigApply===true?{
        applyPair:(agentId:string,modelId:string,effort:Tier)=>{
          if(root.getLastServerInfoMessage()?.features?.agentConfigApply!==true)throw Error('Paseo agent config control is unavailable');
          return root.applyAgentConfig(agentId,{modelId,thinkingOptionId:effort});
        },
      }:{}),
    });
  }finally{
    void root.close().catch(()=>{});
  }
}

export function runLocalPaseoThinkingCommand(home:string,target:Target,authority:Authority):Promise<PaseoThinkingOutcome>{
  return withLocalPaseoThinkingTransport<PaseoThinkingOutcome>(home,transport=>setPaseoThinkingForConversation(transport,target,authority),
    {state:'not-sent',reason:'daemon-unreadable'});
}

export function readLocalPaseoThinkingReceipt(home:string,receipt:ReceiptBinding&{previous?:string}):Promise<PaseoReceiptReadback>{
  return withLocalPaseoThinkingTransport<PaseoReceiptReadback>(home,transport=>readPaseoThinkingReceipt(transport,receipt),
    {state:'unavailable',reason:'daemon-unreadable'});
}


export function readLocalPaseoThinkingTitle(home:string,id:string):Promise<string|null>{
  if(!PASEO_AGENT_ID.test(id))return Promise.resolve(null);
  return withLocalPaseoThinkingTransport<string|null>(home,async daemon=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    const listed=await Promise.race([daemon.list(),new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),3000);})])
      .finally(()=>clearTimeout(timer));
    if(!listed)return null;
    const {agents,complete}=listed;
    const agent=agents.find(row=>row.id===id);
    const title=agent?.title.trim();
    if(!complete||!agent||!title||title.length>300||!isPaseoEffortProvider(agent.provider)||turnHold(agent,true)||
      agents.filter(row=>isVisible(row,title)).length!==1||!daemon.current())return null;
    return title;
  },null).catch(()=>null);
}
