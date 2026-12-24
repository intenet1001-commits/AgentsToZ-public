import {useEffect,useRef,useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {
  AGENT_INSTRUCTIONS_PATH,agentInstructionsDraftFrom,agentInstructionsMcpRowView,agentInstructionsNextStep,agentInstructionsPending,agentInstructionsStatusLine,
  modelDocsStatusLine,normalizeAgentInstructionsView,
  type AgentInstructionsDraft,type AgentInstructionsMcpAgent,type AgentInstructionsMcpCandidate,type AgentInstructionsView,
} from './agentInstructionsProtocol';
import {openPreferredBrowser} from './openPreferredBrowser';

export type AgentInstructionsTransport=(body:Record<string,unknown>)=>Promise<unknown>;
const native:AgentInstructionsTransport=body=>terminalLocalRequest(AGENT_INSTRUCTIONS_PATH,body);
const button='helpdesk-button';

/** Shown, not decided: one status line, a switch per item, one button, one next-step sentence. */
const aiName=(agent:AgentInstructionsMcpAgent)=>agent==='claude'?'Claude Code':'Codex';
export function AgentInstructionsConsentView({view,draft,busy,error,mcpAgent,mcpCandidates,mcpSelected=[],onToggleMcp,onFinishMcp,onChange,onApply,onRetryStatus,onCheckModelDocs,onAcknowledgeModelDocs,onOpenLink}:{view:AgentInstructionsView|null;draft:AgentInstructionsDraft;busy:boolean;error:string;
  mcpAgent?:AgentInstructionsMcpAgent;
  /** Installed AIs the Helpdesk can connect (several at once). Takes the place of `mcpAgent`. */
  mcpCandidates?:AgentInstructionsMcpCandidate[];mcpSelected?:AgentInstructionsMcpAgent[];
  onToggleMcp?:(agent:AgentInstructionsMcpAgent)=>void;onFinishMcp?:(agent:AgentInstructionsMcpAgent)=>void;
  onRetryStatus?:()=>void;onChange:(draft:AgentInstructionsDraft)=>void;onApply:()=>void;onCheckModelDocs?:()=>void;onAcknowledgeModelDocs?:()=>void;onOpenLink?:(url:string)=>void}){
  const ai=mcpAgent==='claude'?'Claude Code':'Codex';
  const many=!mcpAgent&&!!mcpCandidates?.length;
  const ticked=many?mcpCandidates!.filter(candidate=>candidate.signedIn&&mcpSelected.includes(candidate.agent)).map(candidate=>aiName(candidate.agent)):[];
  const attachMcp=draft.integration&&(!!mcpAgent||ticked.length>0);
  const pending=agentInstructionsPending(view);
  const mcp=view?.mcp?.agent===mcpAgent?view?.mcp:undefined;
  const skillMessage=mcp?.skillInstalled===true?`${ai} 아젠투지 스킬이 설치됐어요.`
    :mcp?.skillInstalled===false&&(view?.integration==='on'||mcp.state==='configured')
      ?`${ai} 아젠투지 스킬을 아직 찾지 못했어요. 아젠투지 연동을 켜고 적용해 주세요.`:null;
  const mcpMessage=mcp?{
    configured:`${ai} MCP 설정을 확인했어요.${mcp.skillInstalled===false?'':' 새 AI 대화에서 아젠투지에 프로필을 물어 응답을 확인하세요.'}`,
    'not-configured':`${ai}의 MCP 설정은 적용할 때 준비합니다.`,
    unavailable:`${ai} CLI 또는 아젠투지 MCP 실행 파일을 확인해 주세요.`,
    'needs-attention':`${ai}의 기존 MCP 설정과 충돌해 연결을 추가하지 않았어요. 기존 설정을 확인해 주세요.`,
    failed:`${ai} MCP 연결을 확인하지 못했어요. 다시 적용해 주세요.`,
  }[mcp.state]:null;
  const item=(key:keyof AgentInstructionsDraft,label:string,detail:string)=><div className="helpdesk-switch-row">
    <span><strong>{label}</strong><span>{detail}</span></span>
    <button type="button" role="switch" aria-checked={draft[key]} aria-label={label} data-testid={`agent-instructions-${key}`} className={button} disabled={busy||!view}
      onClick={()=>onChange({...draft,[key]:!draft[key]})}>{draft[key]?'켜짐':'꺼짐'}</button>
  </div>;
  const docsLine=modelDocsStatusLine(view),fresh=view?.modelDocs?.unacknowledged??[],edited=view?.modelDocs?.guidanceChanged??[];
  const link=(url:string,label:string)=><a className={button} href={url} target="_blank" rel="noreferrer" onClick={event=>{if(!onOpenLink)return;event.preventDefault();onOpenLink(url);}}>{label}</a>;
  return <section className="helpdesk-bubble" aria-label="AI 공통 지침" data-testid="agent-instructions-card" data-pending={pending?'true':undefined}>
    <h3>AI 공통 지침</h3>
    {/* Not one-shot (2026-12-11): until a choice is saved this stays on the AI 연결 screen; nothing is written before 적용. */}
    {pending&&<p role="status" data-testid="agent-instructions-pending"><strong>아직 고르지 않았어요.</strong> 아젠투지 연동을 켜거나 끄고 「적용」을 눌러 주세요. 그 전에는 AI 설정 파일에 아무것도 넣지 않아요.</p>}
    <p role="status" data-testid="agent-instructions-status">{view||!error?agentInstructionsStatusLine(view):error}</p>
    {!view&&error&&onRetryStatus&&<button type="button" className={button} onClick={onRetryStatus}>설치 상태 다시 확인</button>}
    {item('integration','아젠투지 연동',mcpAgent?`아젠투지 스킬을 설치하고 선택한 ${ai}에 로컬 MCP를 연결해요.`
      :many?'아젠투지 스킬을 설치하고 아래에서 고른 AI에 로컬 MCP를 연결해요.':'/agentstoz 명령·@/# 호출 규칙·에포트 추천·테스트 규칙')}
    {many&&<ul className="helpdesk-mcp-list" aria-label="MCP를 연결할 AI" data-testid="agent-instructions-mcp-list">{mcpCandidates!.map(candidate=>{
      const row=agentInstructionsMcpRowView(view,candidate);
      return <li key={candidate.agent} data-testid={`agent-instructions-mcp-${candidate.agent}`}>
        <label><input type="checkbox" data-testid={`agent-instructions-mcp-pick-${candidate.agent}`} disabled={busy||!view||!candidate.signedIn||!draft.integration}
          checked={candidate.signedIn&&mcpSelected.includes(candidate.agent)} onChange={()=>onToggleMcp?.(candidate.agent)}/> <span role="status">{row.text}</span></label>
        {row.finish&&onFinishMcp&&<button type="button" className={button} data-testid={`agent-instructions-mcp-finish-${candidate.agent}`} disabled={busy}
          onClick={()=>onFinishMcp(candidate.agent)}>{aiName(candidate.agent)} 연결 마치기</button>}
      </li>;
    })}</ul>}
    {item('englishTranslation','영어 번역 먼저 보여주기','답변 앞에 내 요청의 영어 번역을 붙여요 · 기본은 꺼짐')}
    {item('promptClarity','프롬프트 자동 교정','Anthropic·OpenAI·Google 공식 문서대로 요청을 정확한 지시로 다듬고, 새 모델이 나오면 그 문서를 따라가요 · 기본은 꺼짐')}
    <button type="button" className={button+' helpdesk-primary'} data-testid="agent-instructions-apply" disabled={busy||!view} onClick={onApply}>{busy?'적용하는 중…':attachMcp?`적용하고 ${many?ticked.join('·'):ai} MCP 연결`:'적용'}</button>
    {skillMessage&&<p role="status" data-testid="agent-instructions-skill-status">{skillMessage}</p>}
    {mcpMessage&&<p role="status" data-testid="agent-instructions-mcp-status">{mcpMessage}</p>}
    {(view||!error)&&<p>{error||agentInstructionsNextStep(view,draft)}</p>}
    {docsLine&&<div data-testid="agent-instructions-model-docs">
      <p role="status">{docsLine}</p>
      {fresh.length>0&&<ul aria-label="새로 나온 모델">{fresh.map(model=><li key={`${model.provider}:${model.id}`}>
        <strong>{model.provider}</strong> <code>{model.id}</code> · {model.firstSeenAt.slice(0,10)} {link(model.promptingUrl,'프롬프팅 문서')} {link(model.modelsUrl,'모델 목록')}
      </li>)}</ul>}
      {edited.length>0&&<ul aria-label="검토 뒤 바뀐 공식 가이드" data-testid="agent-instructions-guidance-changed">{edited.map(doc=><li key={doc.id}>
        <strong>{doc.title}</strong>{doc.changedAt?` · ${doc.changedAt.slice(0,10)} 변경 확인`:''} {link(doc.url,'가이드 열기')}
      </li>)}</ul>}
      <div className="helpdesk-actions">
        {onCheckModelDocs&&<button type="button" className={button} data-testid="agent-instructions-model-docs-check" disabled={busy} onClick={onCheckModelDocs}>지금 확인</button>}
        {onAcknowledgeModelDocs&&(fresh.length>0||edited.length>0)&&<button type="button" className={button} data-testid="agent-instructions-model-docs-ack" disabled={busy} onClick={onAcknowledgeModelDocs}>확인했어요</button>}
      </div>
    </div>}
  </section>;
}

/** Whether AgentsToZ may write into this person's own global AI files (src/agentInstructionsConsent.ts). */
export function AgentInstructionsConsentCard({transport=native,mcpAgent,mcpCandidates,onView}:{transport?:AgentInstructionsTransport;mcpAgent?:AgentInstructionsMcpAgent;
  /** Every view the card reads or receives, so the Helpdesk can mark a pending choice. */onView?:(view:AgentInstructionsView)=>void;
  /** Every installed AI the Helpdesk can connect; the signed-in ones start ticked. */mcpCandidates?:AgentInstructionsMcpCandidate[]}){
  const [view,setView]=useState<AgentInstructionsView|null>(null),[draft,setDraft]=useState<AgentInstructionsDraft>(agentInstructionsDraftFrom(null));
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [statusAttempt,setStatusAttempt]=useState(0);
  // Unticked by the person; everything else signed in counts as ticked, so an AI signed in later is offered too.
  const [unticked,setUnticked]=useState<AgentInstructionsMcpAgent[]>([]);
  const alive=useRef(true);
  const viewed=useRef(onView);viewed.current=onView;
  const show=(next:AgentInstructionsView)=>{setView(next);setDraft(agentInstructionsDraftFrom(next));viewed.current?.(next);};
  // The candidates by content, not array identity: a parent re-render must not read the status again.
  const candidatesKey=(mcpCandidates??[]).map(candidate=>`${candidate.agent}:${candidate.signedIn?1:0}`).join(',');
  const candidates=candidatesKey?candidatesKey.split(',').map(part=>{const [agent,signedIn]=part.split(':');return {agent:agent as AgentInstructionsMcpAgent,signedIn:signedIn==='1'};}):[];
  const many=!mcpAgent&&candidates.length>0;
  const selected=candidates.filter(candidate=>candidate.signedIn&&!unticked.includes(candidate.agent)).map(candidate=>candidate.agent);
  const mcpQuery=():Record<string,unknown>=>mcpAgent?{mcpAgent}:many?{mcpAgents:candidates.map(candidate=>candidate.agent)}:{};
  useEffect(()=>{
    alive.current=true;
    let current=true;
    const readFailed=()=>{if(current){setView(null);setError('설치 상태를 읽지 못했어요.');}};
    void transport({operation:'status',...mcpQuery()}).then(value=>{
      if(!current)return;
      const next=normalizeAgentInstructionsView(value);
      // A read after an AI signs in replaces an earlier failed read: its error must not stay under a fresh view.
      if(next){setError('');show(next);}
      else readFailed();
    }).catch(readFailed);
    return()=>{current=false;alive.current=false;};
  },[transport,mcpAgent,candidatesKey,statusAttempt]);
  function retryStatus(){
    setError('');
    setStatusAttempt(attempt=>attempt+1);
  }
  async function apply(){
    if(busy||!view)return;setBusy(true);setError('');
    const agent=draft.integration?mcpAgent:undefined;
    const agents=draft.integration&&many?selected:[];
    try{const next=normalizeAgentInstructionsView(await transport({operation:'apply',...draft,...(agent?{mcpAgent:agent}:agents.length?{mcpAgents:agents}:{})}));if(!alive.current)return;
      if(next){
        // Rows for the AIs not connected this time stay as they were read.
        show(many?{...next,mcpAgents:mergeRows(view.mcpAgents,next.mcpAgents)}:next);
        if(agent&&next.mcp?.agent!==agent||agents.length&&!next.mcpAgents)setError('MCP 연결 결과를 확인하지 못했어요. 앱을 업데이트한 뒤 같은 화면에서 확인해 주세요.');}
      else{setView(null);setError('적용 결과를 확인하지 못했어요.');}}
    catch{if(alive.current){setView(null);setError('적용 결과를 확인하지 못했어요.');}}
    finally{if(alive.current)setBusy(false);}
  }
  async function run(body:Record<string,unknown>,unconfirmed:string,failed:string){
    if(busy)return;setBusy(true);setError('');
    try{const next=normalizeAgentInstructionsView(await transport(body));if(!alive.current)return;if(next)show(next);else setError(unconfirmed);}
    catch(cause){if(alive.current)setError(cause instanceof Error&&cause.message?cause.message:failed);}
    finally{if(alive.current)setBusy(false);}
  }
  const checkModelDocs=()=>run({operation:'model-docs-check'},'확인 결과를 읽지 못했어요. 잠시 뒤 다시 열어 주세요.','공식 모델 문서를 확인하지 못했어요. 네트워크를 확인한 뒤 다시 눌러 주세요.');
  const acknowledge=()=>run({operation:'model-docs-acknowledge'},'확인 표시 결과를 읽지 못했어요.','확인 표시를 저장하지 못했어요.');
  // 「연결 마치기」 for one AI signed in after the choice: the saved choice stays; only that AI's MCP entry is added.
  async function finish(agent:AgentInstructionsMcpAgent){
    if(busy||!view)return;setBusy(true);setError('');
    try{const next=normalizeAgentInstructionsView(await transport({operation:'connect',mcpAgents:[agent]}));if(!alive.current)return;
      if(next?.mcpAgents)setView({...next,mcpAgents:mergeRows(view.mcpAgents,next.mcpAgents)});
      else setError('연결 결과를 확인하지 못했어요. 같은 화면에서 다시 확인해 주세요.');}
    catch(cause){if(alive.current)setError(cause instanceof Error&&cause.message?cause.message:'연결하지 못했어요. 다시 눌러 주세요.');}
    finally{if(alive.current)setBusy(false);}
  }
  const open=(url:string)=>{void openPreferredBrowser(url).catch(()=>setError(`공식 문서를 열지 못했어요. 브라우저에서 직접 여세요: ${url}`));};
  return <AgentInstructionsConsentView view={view} draft={draft} busy={busy} error={error} mcpAgent={mcpAgent} onChange={setDraft}
    {...(many?{mcpCandidates:candidates,mcpSelected:selected,onFinishMcp:(agent:AgentInstructionsMcpAgent)=>void finish(agent),
      onToggleMcp:(agent:AgentInstructionsMcpAgent)=>setUnticked(current=>current.includes(agent)?current.filter(item=>item!==agent):[...current,agent])}:{})}
    onApply={()=>void apply()} onRetryStatus={retryStatus} onCheckModelDocs={()=>void checkModelDocs()}
    onAcknowledgeModelDocs={()=>void acknowledge()} onOpenLink={open}/>;
}

function mergeRows(before:AgentInstructionsView['mcpAgents'],after:AgentInstructionsView['mcpAgents']):AgentInstructionsView['mcpAgents']{
  if(!after)return before;
  return [...(before??[]).filter(row=>!after.some(next=>next.agent===row.agent)),...after];
}
