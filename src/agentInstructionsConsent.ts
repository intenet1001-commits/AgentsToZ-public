import {existsSync,lstatSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {
  AGENTSTOZ_OUTPUT_STYLE_START,
  NO_SHARED_OUTPUT_STYLE_SECTIONS,
  type SharedOutputStyleSections,
} from './agentOutputStyle';
import {
  agyGlobalConfigDir,
  deviceSharedOutputStyleSections,
  installDeviceSharedOutputStyle,
  reshapeDeviceSharedOutputStyle,
} from './agentOutputStyleInstaller';
import {agentsToZInvocationInstalled,agentsToZLocalSkillInstalled,installAgentsToZInvocation,removeAgentsToZInvocation} from './agentstozInvocationInstaller';
import {AGENT_INSTRUCTIONS_MCP_AGENTS,isAgentInstructionsMcpAgent,type AgentInstructionsMcpAgent,type AgentInstructionsSwitch,type AgentInstructionsView} from './agentInstructionsProtocol';
import {ControlProfileError} from './controlProfileContract';
import type {createControlProfileConnections} from './controlProfileConnections';
import {acknowledgeModelDocs,modelDocsSummary,readModelDocsWatchState} from './modelDocsWatch';

/**
 * Whether AgentsToZ may write its shared instructions and skills into this person's own global AI
 * config (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, ~/.gemini/…, Hermes SOUL.md and skill folders).
 *
 * Until 2026-11-10 every sidecar start wrote them unasked. That was right for the owner's own Macs and
 * wrong for another person given the app: their personal AI setup changed the moment the app opened.
 * Now a missing file means «not decided» and nothing is installed. A device whose files already carry
 * an AgentsToZ block (every Mac that ran an earlier build) is grandfathered once as fully on, so it
 * keeps exactly the text it has today. The decision is a preference file in the app data directory;
 * a damaged one reads as «not decided», which installs nothing.
 */
export const AGENT_INSTRUCTIONS_CONSENT_FILE='agent-instructions-consent.json';
export interface AgentInstructionsConsent{
  version:1;
  /** The AgentsToZ integration: /agentstoz skill and @/# call rules, effort advice, tester policy. */
  mode:AgentInstructionsSwitch;
  /** The owner's personal 「English translation first」 output style. Off unless chosen. */
  englishTranslation:AgentInstructionsSwitch;
  /**
   * 「프롬프트 자동 교정」 (2026-12-10): rewrite requests into precise briefs by the provider's official prompting
   * docs, and follow newly published models (src/promptClarityPolicy.ts, src/modelDocsWatch.ts). Off unless
   * chosen; a file written before it existed reads as off — the version stays 1.
   */
  promptClarity:AgentInstructionsSwitch;
  source:'grandfathered'|'user';
  decidedAt:string;
}
/** Where the installers look. Install targets Hermes only when its CLI is present; removal and status look in every existing Hermes home. */
export interface AgentInstructionHomes{
  home:string;
  hermesHome?:string|null;
  hermesHomes?:readonly string[];
  existingHermesHomes?:readonly string[];
}
export class AgentInstructionsError extends Error{constructor(readonly code:string,message:string){super(message);}}

const isSwitch=(value:unknown):value is AgentInstructionsSwitch=>value==='on'||value==='off';

export function readAgentInstructionsConsent(appDataDir:string):AgentInstructionsConsent|null{
  try{
    const path=join(appDataDir,AGENT_INSTRUCTIONS_CONSENT_FILE),stat=lstatSync(path);
    if(!stat.isFile()||stat.size>4096)return null;
    const value=JSON.parse(readFileSync(path,'utf8')) as Record<string,unknown>|null;
    if(!value||typeof value!=='object'||value.version!==1||!isSwitch(value.mode)||!isSwitch(value.englishTranslation))return null;
    return {version:1,mode:value.mode,englishTranslation:value.englishTranslation,promptClarity:isSwitch(value.promptClarity)?value.promptClarity:'off',
      source:value.source==='grandfathered'?'grandfathered':'user',decidedAt:typeof value.decidedAt==='string'?value.decidedAt.slice(0,40):''};
  }catch{return null;}
}

export function writeAgentInstructionsConsent(appDataDir:string,choice:{mode:AgentInstructionsSwitch;englishTranslation:AgentInstructionsSwitch;promptClarity?:AgentInstructionsSwitch;source:'grandfathered'|'user'},now=new Date()):AgentInstructionsConsent{
  // A caller that does not name prompt clarity (an older path such as the community consent setup) keeps the saved choice.
  const promptClarity=choice.promptClarity??readAgentInstructionsConsent(appDataDir)?.promptClarity??'off';
  const value:AgentInstructionsConsent={version:1,mode:choice.mode,englishTranslation:choice.englishTranslation,promptClarity,source:choice.source,decidedAt:now.toISOString()};
  mkdirSync(appDataDir,{recursive:true});
  const path=join(appDataDir,AGENT_INSTRUCTIONS_CONSENT_FILE),temporary=`${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary,JSON.stringify(value),{mode:0o600});renameSync(temporary,path);
  return value;
}

function hermesScanHomes(homes:AgentInstructionHomes):string[]{
  return [...new Set([homes.hermesHome,...(homes.hermesHomes??[]),...(homes.existingHermesHomes??[])].filter((value):value is string=>!!value))];
}

/** Any global instruction file already holding an AgentsToZ block: this device ran an earlier build. */
export function hasAgentsToZInstructionBlocks(homes:AgentInstructionHomes):boolean{
  const agyConfig=agyGlobalConfigDir(homes.home);
  const files=[join(homes.home,'.claude','CLAUDE.md'),join(homes.home,'.codex','AGENTS.md'),join(homes.home,'.gemini','GEMINI.md'),
    ...(agyConfig?[join(agyConfig,'GEMINI.md')]:[]),...hermesScanHomes(homes).map(home=>join(home,'SOUL.md'))];
  return files.some(path=>{
    try{const text=readFileSync(path,'utf8');return text.includes(AGENTSTOZ_OUTPUT_STYLE_START)||text.includes('<!-- AgentsToZ invocation:start -->');}
    catch{return false;}
  });
}

/**
 * The saved decision, or the grandfathered one: when nothing was decided yet but this device's files
 * already carry an AgentsToZ block, record «on, with the English translation» once — exactly what the
 * device has had. If that record cannot be written it still applies to this run.
 */
export function resolveAgentInstructionsConsent(appDataDir:string,homes:AgentInstructionHomes,now=new Date()):AgentInstructionsConsent|null{
  const saved=readAgentInstructionsConsent(appDataDir);
  if(saved)return saved;
  if(!hasAgentsToZInstructionBlocks(homes))return null;
  const grandfathered={mode:'on' as const,englishTranslation:'on' as const,source:'grandfathered' as const};
  try{return writeAgentInstructionsConsent(appDataDir,grandfathered,now);}
  catch{return {version:1,...grandfathered,promptClarity:'off',decidedAt:now.toISOString()};}
}

export function outputStyleSectionsFor(consent:AgentInstructionsConsent|null):SharedOutputStyleSections{
  if(!consent)return {...NO_SHARED_OUTPUT_STYLE_SECTIONS};
  return {englishTranslation:consent.englishTranslation==='on',integration:consent.mode==='on',promptClarity:consent.promptClarity==='on'};
}

export function agentInstructionsIntegrationAllowed(appDataDir:string,homes:AgentInstructionHomes):boolean{
  return resolveAgentInstructionsConsent(appDataDir,homes)?.mode==='on';
}

/**
 * Sidecar start: keep the files at what was agreed. Before a decision nothing is written. An «off»
 * that is already decided is not undone here again — the person's 적용 removed it then.
 */
export function syncAgentInstructions(appDataDir:string,homes:AgentInstructionHomes){
  const consent=resolveAgentInstructionsConsent(appDataDir,homes);
  const sections=outputStyleSectionsFor(consent);
  const outputStyle=sections.englishTranslation||sections.integration||sections.promptClarity
    ?installDeviceSharedOutputStyle({home:homes.home,hermesHome:homes.hermesHome??null,sections}):[];
  const invocation=consent?.mode==='on'?installAgentsToZInvocation({home:homes.home,hermesHomes:homes.hermesHomes??[]}):[];
  return {consent,outputStyle,invocation};
}

export function agentInstructionsStatus(appDataDir:string,homes:AgentInstructionHomes):AgentInstructionsView{
  const consent=resolveAgentInstructionsConsent(appDataDir,homes);
  const scan={home:homes.home,hermesHomes:hermesScanHomes(homes)};
  const outputStyle=deviceSharedOutputStyleSections(scan);
  return {
    decided:!!consent,
    integration:consent?.mode??null,
    englishTranslation:consent?.englishTranslation??null,
    promptClarity:consent?.promptClarity??null,
    source:consent?.source??null,
    installed:{integration:outputStyle.integration||agentsToZInvocationInstalled(scan),englishTranslation:outputStyle.englishTranslation,promptClarity:outputStyle.promptClarity},
    modelDocs:modelDocsSummary(readModelDocsWatchState(appDataDir)),
  };
}

/** The person's choice from the consent card: save it, then make the files match — what is on is installed, what is off removed. */
export function applyAgentInstructionsChoice(appDataDir:string,homes:AgentInstructionHomes,choice:{integration:boolean;englishTranslation:boolean;promptClarity?:boolean},now=new Date()):AgentInstructionsView{
  const consent=writeAgentInstructionsConsent(appDataDir,{mode:choice.integration?'on':'off',englishTranslation:choice.englishTranslation?'on':'off',
    promptClarity:choice.promptClarity===undefined?undefined:choice.promptClarity?'on':'off',source:'user'},now);
  const sections=outputStyleSectionsFor(consent);
  const scan={home:homes.home,hermesHomes:hermesScanHomes(homes)};
  if(sections.englishTranslation||sections.integration||sections.promptClarity)installDeviceSharedOutputStyle({home:homes.home,hermesHome:homes.hermesHome??null,sections});
  // Every other copy already there (a Hermes profile, a home whose CLI is gone) follows the same choice; none is created.
  reshapeDeviceSharedOutputStyle({...scan,sections});
  if(consent.mode==='on')installAgentsToZInvocation({home:homes.home,hermesHomes:homes.hermesHomes??[]});
  else removeAgentsToZInvocation(scan);
  return agentInstructionsStatus(appDataDir,homes);
}

type AgentInstructionsRequestContext={appDataDir:string;homes:()=>AgentInstructionHomes;now?:Date};

/** `/api/agent-runtime/agent-instructions` (capability-protected, this device's app only): status, apply, remove. */
export function handleAgentInstructionsRequest(body:unknown,context:AgentInstructionsRequestContext):AgentInstructionsView{
  const request=body&&typeof body==='object'&&!Array.isArray(body)?body as Record<string,unknown>:null;
  if(!request)throw new AgentInstructionsError('AGENT_INSTRUCTIONS_REQUEST_INVALID','요청 형식을 확인하지 못했습니다.');
  const operation=request.operation??'status';
  if(operation==='status')return agentInstructionsStatus(context.appDataDir,context.homes());
  if(operation==='remove')return applyAgentInstructionsChoice(context.appDataDir,context.homes(),{integration:false,englishTranslation:false,promptClarity:false},context.now);
  if(operation==='apply'){
    if(typeof request.integration!=='boolean'||typeof request.englishTranslation!=='boolean'||(request.promptClarity!==undefined&&typeof request.promptClarity!=='boolean'))
      throw new AgentInstructionsError('AGENT_INSTRUCTIONS_REQUEST_INVALID','켜고 끌 항목을 확인하지 못했습니다.');
    return applyAgentInstructionsChoice(context.appDataDir,context.homes(),{integration:request.integration,englishTranslation:request.englishTranslation,
      promptClarity:request.promptClarity as boolean|undefined},context.now);
  }
  if(operation==='model-docs-acknowledge'){acknowledgeModelDocs(context.appDataDir,context.now);return agentInstructionsStatus(context.appDataDir,context.homes());}
  throw new AgentInstructionsError('AGENT_INSTRUCTIONS_REQUEST_INVALID','지원하지 않는 요청입니다.');
}

/**
 * The same request with 「지금 확인」 (`model-docs-check`), which reads the providers' pages now. It needs the
 * prompt-clarity switch on: with it off this device does not follow model pages at all.
 */
export async function handleAgentInstructionsRequestAsync(body:unknown,context:AgentInstructionsRequestContext&{checkModelDocs:()=>Promise<unknown>},
  connections?:AgentInstructionsConnections):Promise<AgentInstructionsView>{
  const operation=body&&typeof body==='object'&&!Array.isArray(body)?(body as Record<string,unknown>).operation:undefined;
  if(operation!=='model-docs-check')return connections?handleAgentInstructionsWithMcp(body,context,connections):handleAgentInstructionsRequest(body,context);
  if(readAgentInstructionsConsent(context.appDataDir)?.promptClarity!=='on')
    throw new AgentInstructionsError('MODEL_DOCS_OFF','프롬프트 자동 교정을 켜고 적용한 뒤에 새 모델 문서를 확인할 수 있어요.');
  await context.checkModelDocs();
  return agentInstructionsStatus(context.appDataDir,context.homes());
}

type AgentInstructionsConnections=()=>Pick<ReturnType<typeof createControlProfileConnections>,'inspect'|'install'>;

type McpRow=NonNullable<AgentInstructionsView['mcp']>;

/** The agents named by `mcpAgent` (one, older card) or `mcpAgents` (the ones the person ticked). Null: none named. */
function requestedMcpAgents(request:Record<string,unknown>|null):AgentInstructionsMcpAgent[]|null{
  if(!request)return null;
  if(request.mcpAgents!==undefined){
    const list=request.mcpAgents;
    if(request.mcpAgent!==undefined||!Array.isArray(list)||list.length===0||list.length>AGENT_INSTRUCTIONS_MCP_AGENTS.length||
      !list.every(isAgentInstructionsMcpAgent)||new Set(list).size!==list.length)
      throw new AgentInstructionsError('AGENT_INSTRUCTIONS_REQUEST_INVALID','연결할 AI를 확인하세요.');
    return [...list];
  }
  if(request.mcpAgent===undefined)return null;
  if(!isAgentInstructionsMcpAgent(request.mcpAgent))throw new AgentInstructionsError('AGENT_INSTRUCTIONS_REQUEST_INVALID','연결할 AI와 아젠투지 연동 선택을 확인하세요.');
  return [request.mcpAgent];
}

/**
 * The Helpdesk registers the AgentsToZ MCP with the same explicit opt-in as the skill (2026-12-11): every AI the person
 * ticked in one 적용 (`mcpAgents`), and `connect` later finishes one that was signed in afterwards — always on the
 * person's click, never at start. Each row also says whether that AI's /agentstoz skill is there, so a skill without its
 * MCP shows as unfinished instead of silently failing in a conversation.
 */
export async function handleAgentInstructionsWithMcp(body:unknown,context:AgentInstructionsRequestContext,
  connections:AgentInstructionsConnections):Promise<AgentInstructionsView>{
  const request=body&&typeof body==='object'&&!Array.isArray(body)?body as Record<string,unknown>:null;
  const agents=requestedMcpAgents(request);
  if(agents===null||!request)return handleAgentInstructionsRequest(body,context);
  const operation=request.operation;
  if(operation==='connect'){
    // Finishing a connection never changes the saved choice: it needs the integration already agreed to.
    if(readAgentInstructionsConsent(context.appDataDir)?.mode!=='on')
      throw new AgentInstructionsError('AGENT_INSTRUCTIONS_NOT_AGREED','아젠투지 연동을 켜고 적용한 뒤에 AI를 연결할 수 있어요.');
  }else if(operation!=='status'&&(operation!=='apply'||request.integration!==true))
    throw new AgentInstructionsError('AGENT_INSTRUCTIONS_REQUEST_INVALID','연결할 AI와 아젠투지 연동 선택을 확인하세요.');
  const homes=context.homes();
  const view=operation==='connect'?agentInstructionsStatus(context.appDataDir,homes):handleAgentInstructionsRequest(body,{...context,homes:()=>homes});
  const install=operation==='apply'||operation==='connect';
  const rows:McpRow[]=[];
  // One at a time: each writes its own CLI's config, and a failure for one leaves the others as they are.
  for(const agent of agents){
    let state:McpRow['state'];
    try{
      const host=connections();
      state=(install?(await host.install(agent)).connection:await host.inspect(agent)).state;
    }catch(error){
      // Applying the skill and configuring the CLI are independent. Report the partial result so the person can retry safely.
      const code=error instanceof ControlProfileError?error.code:null;
      state=code==='CONTROL_CONNECTION_CONFLICT'?'needs-attention':code==='CONTROL_CONNECTION_UNAVAILABLE'?'unavailable':'failed';
    }
    rows.push({agent,state,skillInstalled:agentsToZLocalSkillInstalled(homes.home,agent)});
  }
  // `mcp` stays the single-agent answer older cards read; `mcpAgents` carries every row.
  return {...view,...(request.mcpAgent!==undefined?{mcp:rows[0]!}:{mcpAgents:rows})};
}

/** The Hermes homes that exist (absolute paths only), for removal and status. */
export function existingHermesHomes(candidates:readonly (string|null|undefined)[]):string[]{
  return [...new Set(candidates.filter((value):value is string=>!!value&&isAbsolute(value)&&existsSync(value)))];
}
