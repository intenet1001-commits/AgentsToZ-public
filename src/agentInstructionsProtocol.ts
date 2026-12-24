import type {ModelDocsSummary} from './modelDocsWatchFile';
import {OFFICIAL_GUIDANCE_HOSTS} from './officialGuidanceDocs';

/** Browser-safe half of src/agentInstructionsConsent.ts: the card's request path, view and wording. */
export const AGENT_INSTRUCTIONS_PATH='/api/agent-runtime/agent-instructions';
export type AgentInstructionsSwitch='on'|'off';
export type AgentInstructionsMcpAgent='codex'|'claude';
export const AGENT_INSTRUCTIONS_MCP_AGENTS:readonly AgentInstructionsMcpAgent[]=['codex','claude'];
type AgentInstructionsMcpState='configured'|'not-configured'|'unavailable'|'needs-attention'|'failed';
const MCP_STATES=['configured','not-configured','unavailable','needs-attention','failed'];
export function isAgentInstructionsMcpAgent(value:unknown):value is AgentInstructionsMcpAgent{return value==='codex'||value==='claude';}
export interface AgentInstructionsMcpRow{agent:AgentInstructionsMcpAgent;state:AgentInstructionsMcpState;skillInstalled?:boolean}
export interface AgentInstructionsView{
  /** false: nothing was chosen yet on this device, so nothing is installed. */
  decided:boolean;
  integration:AgentInstructionsSwitch|null;
  englishTranslation:AgentInstructionsSwitch|null;
  /** 「프롬프트 자동 교정」: precise briefs by official prompting docs, following new models (src/promptClarityPolicy.ts). */
  promptClarity:AgentInstructionsSwitch|null;
  /** grandfathered: this device already had the instructions before the choice existed. */
  source:'grandfathered'|'user'|null;
  /** What the global AI files hold right now, whatever was chosen. */
  installed:{integration:boolean;englishTranslation:boolean;promptClarity:boolean};
  /** The model-docs follower's last result (src/modelDocsWatch.ts); null from a sidecar that predates it. */
  modelDocs:ModelDocsSummary|null;
  /** The chosen AI's skill and MCP configuration readback. Tool execution is checked in a new session. */
  mcp?:AgentInstructionsMcpRow;
  /** One row per AI asked about together (`mcpAgents`): the Helpdesk connects every ticked, signed-in AI at once. */
  mcpAgents?:AgentInstructionsMcpRow[];
}
export interface AgentInstructionsDraft{integration:boolean;englishTranslation:boolean;promptClarity:boolean}

const OFFICIAL_DOC_HOSTS=new Set(['platform.claude.com','docs.claude.com','docs.anthropic.com','developers.openai.com','platform.openai.com','aistudio.google.com','ai.google.dev',...OFFICIAL_GUIDANCE_HOSTS]);
const officialUrl=(value:unknown)=>{try{const url=new URL(String(value));return url.protocol==='https:'&&OFFICIAL_DOC_HOSTS.has(url.hostname)?url.href:null;}catch{return null;}};
const shortText=(value:unknown,max:number)=>typeof value==='string'&&value.length<=max?value:null;
function normalizeModelDocs(value:unknown):ModelDocsSummary|null{
  const v=value&&typeof value==='object'?value as Record<string,any>:null;
  if(!v||!shortText(v.reviewedAt,40))return null;
  const unacknowledged=(Array.isArray(v.unacknowledged)?v.unacknowledged:[]).slice(0,10).flatMap((item:any)=>{
    const id=shortText(item?.id,48),provider=shortText(item?.provider,40),firstSeenAt=shortText(item?.firstSeenAt,40);
    const promptingUrl=officialUrl(item?.promptingUrl),modelsUrl=officialUrl(item?.modelsUrl);
    return id&&provider&&firstSeenAt&&promptingUrl&&modelsUrl?[{id,provider,firstSeenAt,promptingUrl,modelsUrl}]:[];
  });
  // A sidecar that predates the guidance follow-up sends neither list: both read as empty.
  const guidanceChanged=(Array.isArray(v.guidanceChanged)?v.guidanceChanged:[]).slice(0,10).flatMap((item:any)=>{
    const id=shortText(item?.id,64),title=shortText(item?.title,120),url=officialUrl(item?.url),changedAt=shortText(item?.changedAt,40);
    return id&&title&&url&&changedAt!==null?[{id,title,url,changedAt}]:[];
  });
  return {reviewedAt:v.reviewedAt,checkedAt:shortText(v.checkedAt,40),failing:(Array.isArray(v.failing)?v.failing:[]).filter((name:unknown)=>shortText(name,40)).slice(0,3),unacknowledged,
    guidanceChanged,guidanceFailing:(Array.isArray(v.guidanceFailing)?v.guidanceFailing:[]).filter((name:unknown)=>shortText(name,120)).slice(0,10)};
}

export function normalizeAgentInstructionsView(value:unknown):AgentInstructionsView|null{
  const v=value&&typeof value==='object'?value as Record<string,any>:null;
  const sw=(x:unknown)=>x==='on'||x==='off'?x:null;
  if(!v||typeof v.decided!=='boolean'||!v.installed||typeof v.installed.integration!=='boolean'||typeof v.installed.englishTranslation!=='boolean')return null;
  const mcp=v.mcp,rows=v.mcpAgents;
  const badRow=(row:any)=>!row||!isAgentInstructionsMcpAgent(row.agent)||!MCP_STATES.includes(row.state)||(row.skillInstalled!==undefined&&typeof row.skillInstalled!=='boolean');
  if(mcp!==undefined&&badRow(mcp))return null;
  if(rows!==undefined&&(!Array.isArray(rows)||rows.length>AGENT_INSTRUCTIONS_MCP_AGENTS.length||rows.some(badRow)))return null;
  const row=(value:any):AgentInstructionsMcpRow=>({agent:value.agent,state:value.state,...(typeof value.skillInstalled==='boolean'?{skillInstalled:value.skillInstalled}:{})});
  return {decided:v.decided,integration:sw(v.integration),englishTranslation:sw(v.englishTranslation),promptClarity:sw(v.promptClarity),
    source:v.source==='grandfathered'||v.source==='user'?v.source:null,
    installed:{integration:v.installed.integration,englishTranslation:v.installed.englishTranslation,promptClarity:v.installed.promptClarity===true},
    modelDocs:normalizeModelDocs(v.modelDocs),
    ...(mcp?{mcp:row(mcp)}:{}),...(rows?{mcpAgents:rows.map(row)}:{})};
}

/** Still waiting for the person: nothing chosen yet on this device. The Helpdesk keeps the card visible until then. */
export function agentInstructionsPending(view:AgentInstructionsView|null):boolean{
  return !!view&&!view.decided;
}

/** An AI the Helpdesk can connect: its CLI is installed, and whether its account is signed in. */
export interface AgentInstructionsMcpCandidate{agent:AgentInstructionsMcpAgent;signedIn:boolean}

/**
 * What one AI's row says and offers. `finish`: the integration is agreed and this AI is signed in, but its MCP entry is
 * not there yet — the app offers 「연결 마치기」 (the person still clicks; nothing is written by itself).
 */
export function agentInstructionsMcpRowView(view:AgentInstructionsView|null,candidate:AgentInstructionsMcpCandidate):{text:string;finish:boolean}{
  const ai=candidate.agent==='claude'?'Claude Code':'Codex';
  const row=view?.mcpAgents?.find(item=>item.agent===candidate.agent);
  const agreed=view?.integration==='on';
  if(row?.state==='configured')return {text:row.skillInstalled===false
    ?`${ai} · MCP 연결됨 · 아젠투지 스킬을 아직 찾지 못했어요. 적용을 한 번 더 눌러 주세요.`
    :`${ai} · 연결됨 · 새 AI 대화에서 아젠투지에 프로필을 물어 응답을 확인하세요.`,finish:false};
  if(!candidate.signedIn)return {text:agreed&&row?.skillInstalled
    ?`${ai} · 스킬은 있지만 MCP 연결이 아직이에요 · 로그인하면 여기서 연결을 마칠 수 있어요.`
    :`${ai} · 로그인하면 연결할 수 있어요.`,finish:false};
  if(row?.state==='needs-attention')return {text:`${ai} · 기존 MCP 설정과 충돌해 연결을 추가하지 않았어요. 기존 설정을 확인해 주세요.`,finish:false};
  if(row?.state==='unavailable')return {text:`${ai} · CLI 또는 아젠투지 MCP 실행 파일을 확인해 주세요.`,finish:false};
  if(!agreed)return {text:`${ai} · 적용을 누르면 함께 연결해요.`,finish:false};
  return {text:row?.state==='failed'?`${ai} · MCP 연결을 확인하지 못했어요. 다시 연결해 주세요.`
    :`${ai} · ${row?.skillInstalled?'스킬은 있지만 MCP 연결이 아직이에요.':'아직 연결하지 않았어요.'}`,finish:true};
}

/** The switches start where the device is: the saved choice, or — before one — integration on and translation off. */
export function agentInstructionsDraftFrom(view:AgentInstructionsView|null):AgentInstructionsDraft{
  if(!view?.decided)return {integration:true,englishTranslation:false,promptClarity:false};
  return {integration:view.integration==='on',englishTranslation:view.englishTranslation==='on',promptClarity:view.promptClarity==='on'};
}

export function agentInstructionsStatusLine(view:AgentInstructionsView|null):string{
  if(!view)return '설치 상태를 확인하는 중이에요.';
  const {integration,englishTranslation,promptClarity}=view.installed;
  if(!view.decided)return integration||englishTranslation||promptClarity?'아직 고르지 않았지만 이전에 넣은 지침이 남아 있어요.':'아직 고르지 않았어요 · AI 설정 파일에 아무것도 넣지 않았어요.';
  if(!integration&&!englishTranslation&&!promptClarity)return '꺼져 있어요 · AI 설정 파일에 아젠투지 지침이 없어요.';
  return `켜져 있어요 · ${[integration&&'아젠투지 연동',englishTranslation&&'영어 번역 먼저',promptClarity&&'프롬프트 자동 교정'].filter(Boolean).join('·')}${view.source==='grandfathered'?' (이 기기에 이미 있던 그대로)':''}`;
}

export function agentInstructionsNextStep(view:AgentInstructionsView|null,draft:AgentInstructionsDraft):string{
  const same=!!view?.decided&&(view.integration==='on')===draft.integration&&(view.englishTranslation==='on')===draft.englishTranslation&&(view.promptClarity==='on')===draft.promptClarity;
  const any=draft.integration||draft.englishTranslation||draft.promptClarity;
  if(same)return any?'새로 여는 AI 대화부터 적용돼요. 끄고 적용하면 아젠투지가 넣은 부분만 지워요.':'켜고 싶어지면 스위치를 켜고 적용을 눌러 주세요.';
  if(!any)return '적용을 누르면 아젠투지가 넣은 부분만 지우고, 내가 쓴 내용은 그대로 둬요.';
  return '적용을 누르면 Claude·Codex·Antigravity·Hermes의 전역 설정 파일에 켠 항목만 넣어요. 내가 쓴 내용은 그대로 둬요.';
}

/** One line about the model-docs follower, or null when prompt clarity is off. */
export function modelDocsStatusLine(view:AgentInstructionsView|null):string|null{
  if(view?.promptClarity!=='on')return null;
  const docs=view.modelDocs;
  if(!docs)return '모델 문서 확인 상태를 읽지 못했어요.';
  const checked=docs.checkedAt?`${docs.checkedAt.slice(0,10)} 확인`:'아직 확인 전';
  const fresh=docs.unacknowledged.length?` · 새 모델 ${docs.unacknowledged.length}개`:' · 새 모델 없음';
  const edited=docs.guidanceChanged.length?` · 바뀐 프롬프팅 가이드 ${docs.guidanceChanged.length}개`:'';
  const failingNames=[...docs.failing,...(docs.guidanceFailing.length?[`가이드 ${docs.guidanceFailing.length}개`]:[])];
  const failing=failingNames.length?` · ${failingNames.join('·')} 문서를 읽지 못했어요`:'';
  return `공식 모델 문서 ${docs.reviewedAt} 기준 · ${checked}${docs.checkedAt?fresh+edited:''}${failing}`;
}
