import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RemoteAgentsList} from '../../src/RemoteAgentsList';
import {AI_TERMINAL_UNKNOWN_REQUEST_ERROR} from '../../src/aiTerminalProtocol';
import {MOBILE_AGENTS_UPDATE_REQUIRED} from '../../src/mobileAgents';
import '../../src/remote-control-portal.css';

// A scripted Mac for 「에이전트」 with terminal-activity-v1 (tests/remote-agents-activity-ui.mjs). `?mac=activity|plain|legacy`:
// advertises the feature / lists features without it / refuses `capabilities` (a Mac that predates it). `?screen=0`: a Mac
// without 「에이전트 화면」, so a press opens the Workroom directly.
const query=new URLSearchParams(location.search);
const mac=query.get('mac')??'activity';
const WR1='55555555-5555-4555-8555-555555555501',WR2='55555555-5555-4555-8555-555555555502',WR3='55555555-5555-4555-8555-555555555503',EXT='ag_'+'a'.repeat(32);
const row=(ref:string,kind:string,state:string,title:string,ageSeconds:number)=>({ref,kind,projectId:'project-a-0001',project:'프로젝트 A',agent:'claude',
  surface:kind==='workroom'?'workroom':'cmux',state,title,branch:'main',ageSeconds,open:kind==='workroom'?'workroom':'window'});
const state={
  // The Mac's own list: WR2 is idle there (a finished turn), WR1 working, WR3 idle.
  rows:[row(EXT,'external','working','다른 앱 대화',20),row(WR1,'workroom','working','첫 워크룸',30),row(WR2,'workroom','idle','끝난 워크룸',60),row(WR3,'workroom','idle','쉬는 워크룸',600)],
  activity:[{sessionId:WR1,state:'needs-answer',since:1_000,exact:true},{sessionId:WR2,state:'turn-finished',since:2_000,exact:true},{sessionId:WR3,state:'idle',since:500,exact:true}] as any[],
  ops:[] as string[],times:[] as number[],failActivity:false,holdActivity:false,held:[] as (()=>void)[],inFlight:0,maxInFlight:0,
};
const reply=<T,>(value:T)=>new Promise<T>(resolve=>setTimeout(()=>resolve(value),20));
async function terminal(request:any){
  state.ops.push(request.operation+(request.capabilities?':capabilities':''));
  if(request.operation==='list'){
    if(request.capabilities&&mac==='legacy')throw Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
    return reply({sessions:[],...(request.capabilities?{features:['terminal-submission-v1',...(mac==='activity'?['terminal-activity-v1']:[])]}:{})});
  }
  if(request.operation==='activity'){
    if(mac!=='activity')throw Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
    state.times.push(Date.now());state.inFlight++;state.maxInFlight=Math.max(state.maxInFlight,state.inFlight);
    try{
      if(state.holdActivity)await new Promise<void>(resolve=>state.held.push(resolve));
      if(state.failActivity)throw Error('네트워크 오류');
      return await reply({activity:state.activity});
    }finally{state.inFlight--;}
  }
  throw Error('이 테스트 Mac에는 없는 요청입니다.');
}
async function workspace(request:any){
  const action=request.workspace.action;
  if(action==='agents.list')return reply({kind:'workspace',action,agents:{rows:state.rows}});
  if(action==='agents.screen'){
    if(query.get('screen')==='0')throw Error(MOBILE_AGENTS_UPDATE_REQUIRED);
    return reply({kind:'workspace',action,agentScreen:{status:'text',truncated:false,capturedAt:new Date().toISOString(),lines:['화면']}});
  }
  throw Error('이 테스트 Mac에는 없는 요청입니다.');
}
function Fixture(){
  const [opened,setOpened]=useState<string[]>([]);
  Object.assign(window,{agentsActivity:{state,opened}});
  return <div className="remote-panel" style={{padding:'0 16px'}}><output data-testid="opened">{JSON.stringify(opened)}</output>
    <RemoteAgentsList host="host-a" hostName="Mac A" online ready support="ready" projects={[{controlId:'project-a-0001',name:'프로젝트 A'}]}
      transport={workspace as any} terminalTransport={terminal} onOpenWorkroom={entry=>setOpened(list=>[...list,JSON.stringify(entry)])}
      fallback={<p data-testid="older-feeds">이전 목록</p>}/></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
