import {useEffect,useRef,useState} from 'react';
import {agentInstructionsPending,normalizeAgentInstructionsView} from './agentInstructionsProtocol';

/**
 * The first-run Helpdesk opened once and was easy to close without choosing (2026-12-11 audit): a new person then never
 * got the /agentstoz skill or the AgentsToZ MCP, and nothing said so. Until a choice is saved, the header's Helpdesk
 * button and the tools group carry a quiet marker, and the Helpdesk opens on 「AI 연결」. No modal comes back and
 * no AI settings file is written — reading the status changes none.
 */
export const AGENT_INSTRUCTIONS_PENDING_TITLE='AI 공통 지침을 아직 고르지 않았어요 — 헬프데스크 › AI 연결에서 켜거나 끄고 적용해 주세요.';

export type AgentInstructionsStatusRead=(body:Record<string,unknown>)=>Promise<unknown>;

/** The tools group's count: lock recovery first, then one for the pending choice. */
export function toolsAttention(orphans:{count:number;title:string},pending:boolean):{count:number;title:string}|undefined{
  const count=orphans.count+(pending?1:0);
  if(!count)return undefined;
  return {count,title:[orphans.count?orphans.title:'',pending?AGENT_INSTRUCTIONS_PENDING_TITLE:''].filter(Boolean).join(' · ')};
}

/** Read at start and whenever the Helpdesk closes. A failed read keeps the last answer (no marker by default). */
export function useAgentInstructionsPending(enabled:boolean,helpdeskOpen:boolean,read:AgentInstructionsStatusRead):boolean{
  const [pending,setPending]=useState(false);
  const wasOpen=useRef(helpdeskOpen),alive=useRef(true),reader=useRef(read);
  reader.current=read;
  const refresh=useRef(async()=>{
    try{const view=normalizeAgentInstructionsView(await reader.current({operation:'status'}));if(alive.current&&view)setPending(agentInstructionsPending(view));}
    catch{/* keep the last answer; the Helpdesk card reports read failures itself */}
  });
  useEffect(()=>{
    alive.current=true;
    if(enabled)void refresh.current();
    return()=>{alive.current=false;};
  },[enabled]);
  useEffect(()=>{
    if(enabled&&wasOpen.current&&!helpdeskOpen)void refresh.current();
    wasOpen.current=helpdeskOpen;
  },[enabled,helpdeskOpen]);
  return enabled&&pending;
}

