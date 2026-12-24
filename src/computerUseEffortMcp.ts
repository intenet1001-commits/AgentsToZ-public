import {createHash} from 'node:crypto';
import {DESKTOP_EFFORT_LEVELS,DESKTOP_SELECTION_ACTIONS,DESKTOP_SELECTION_HOLDS,EFFORT_APPS,EFFORT_PHASES} from './computerUseEffortProtocol';
import {AUTOMATIC_DESKTOP_MODEL_APPS,DESKTOP_SESSION_ONLY_LABELS,desktopProviderIdAnyApp,desktopSelectionWithProviderId} from './computerUseEffortDesktopSelection';
import {EFFORT_ATTENTION_CODES,EFFORT_ATTENTION_PERSON_LINES,type EffortAttentionCode} from './computerUseEffortAttention';
import {CODEX_DESKTOP_BUNDLE_ID} from './codexDesktopProjectSubmit';
export const COMPUTER_USE_EFFORT_MCP_TOOL={
  name:'agentstoz_use_desktop_effort',
  description:`Configure one desktop chat under its Computer Use grant. Call status alone. Report currentTurnRuntime even when off and modelAutoEnabled when relevant. currentConversation verifies the caller’s Codex Desktop chat, including iPhone turns on this Mac. For that chat omit conversation on boundary. Otherwise give the exact conversation. In Auto ON send one boundary with bundleId for each work phase. If authorized, supply selection {model (label), modelId (native ID), effort, provider (required for Hermes, Orca, Paseo)}. In supported Codex or Claude use automaticModel=true when the person delegates the model. Otherwise adjust effort only. Your own app delegates screen work to a helper Workroom. Helpers call claim. For paseo-native, read status and keep the original receipt if one value is unconfirmed. Observe before act. Use screen, selectionAction and the exact option labels. Effort-only option is {effort}. Outside Codex a model choice needs provider and scope=conversation. Hold if the option or scope is unconfirmed. Follow inputDispatched:false and one-time picker-dismissal guidance. Never change providers, accounts, global defaults or service tiers. Never type or send a prompt. Observe the closed picker and values, then report separately with finish=true. Show conversationStart and each new conversationContext with previous and selected values and appliesFrom. Repeat conversationContext.launchDefault.line verbatim once. Report the first next-turn runtime values once, or say unavailable. Do not poll or send a turn for proof. A manual change pauses the chat. Read the original receipt for uncertainty. Never replay. Repeat personLine verbatim once. Send no boundary while it applies. Do not resend that phase.`,
  inputSchema:{type:'object',properties:{
    operation:{type:'string',enum:['status','boundary','claim','observe','report','action','receipt','hold']},
    reason:{type:'string',enum:[...DESKTOP_SELECTION_HOLDS,'target-changed','input-in-use','manual-change']},
    requestId:{type:'string',pattern:'^[A-Za-z0-9_-]{8,128}$'},taskId:{type:'string',pattern:'^[A-Za-z0-9_-]{8,128}$'},jobId:{type:'string',pattern:'^ej_[a-f0-9]{32}$'},
    phase:{type:'string',enum:EFFORT_PHASES},context:{type:'string',maxLength:4000},
    automaticModel:{const:true},
    selection:{type:'object',properties:{model:{type:'string',maxLength:100},modelId:{type:'string',pattern:'^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$'},effort:{type:'string',enum:DESKTOP_EFFORT_LEVELS},provider:{type:'string',maxLength:100}},required:['model','modelId','effort'],additionalProperties:false},
    selectionAction:{type:'string',enum:DESKTOP_SELECTION_ACTIONS},
    option:{type:'object',properties:{model:{type:'string',maxLength:100},effort:{type:'string',maxLength:40},scope:{const:'conversation'},provider:{type:'string',maxLength:100},scopeLabel:{type:'string',enum:DESKTOP_SESSION_ONLY_LABELS}},additionalProperties:false},
    bundleId:{type:'string',enum:EFFORT_APPS.map(a=>a.bundleId)},
    observationId:{type:'string',maxLength:200},conversation:{type:'string',maxLength:300},model:{type:'string',maxLength:100},effort:{type:'string',enum:DESKTOP_EFFORT_LEVELS},
    composerEmpty:{type:'boolean'},pickerOpen:{type:'boolean'},finish:{type:'boolean'},running:{type:'boolean'},provider:{type:'string',maxLength:100},confirmationModel:{type:'string',maxLength:100},
    chatKind:{type:'string',enum:['structured','terminal']},notice:{type:'string',maxLength:200},
    agentSession:{type:'string',pattern:'^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',description:'Orca boundary only: this session\'s ORCA_AGENT_SESSION_ID, if known. The host checks it; omit it otherwise.'},
    screen:{type:'object',properties:{conversation:{type:'string',maxLength:300},model:{type:'string',maxLength:100},effort:{type:'string',enum:DESKTOP_EFFORT_LEVELS},composerEmpty:{type:'boolean'},pickerOpen:{type:'boolean'},running:{type:'boolean'},provider:{type:'string',maxLength:100},confirmationModel:{type:'string',maxLength:100},chatKind:{type:'string',enum:['structured','terminal']},notice:{type:'string',maxLength:200}},required:['conversation','model','effort','composerEmpty','pickerOpen'],additionalProperties:false},
    action:{type:'object',properties:{operation:{type:'string',enum:['focus-app','click','key']},requestId:{type:'string'},observationId:{type:'string'},applicationId:{type:'string'},displayId:{type:'string'},x:{type:'number'},y:{type:'number'},button:{type:'string',enum:['left']},clickCount:{type:'integer',enum:[1]},axOnly:{type:'boolean'},pointer:{type:'boolean'},key:{type:'string',enum:['Escape','Tab','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']},modifiers:{type:'array',maxItems:0}},required:['operation','requestId','observationId'],additionalProperties:false},
  },required:['operation'],additionalProperties:false},
} as const;
export function computerUseEffortMcpRequest(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('에포트 요청을 확인하세요.');
  const v=value as Record<string,unknown>;
  if(typeof v.operation!=='string'||!(COMPUTER_USE_EFFORT_MCP_TOOL.inputSchema.properties.operation.enum as readonly string[]).includes(v.operation))throw Error('에포트 동작을 확인하세요.');
  if(Object.keys(v).some(k=>!Object.hasOwn(COMPUTER_USE_EFFORT_MCP_TOOL.inputSchema.properties,k)))throw Error('에포트 요청의 추가 항목을 확인하세요.');
  const mayBindOwnCodex = v.bundleId === CODEX_DESKTOP_BUNDLE_ID && v.conversation === undefined;
  const namedConversation = typeof v.conversation === 'string' && !!v.conversation.trim();
  if(Object.hasOwn(v,'automaticModel')&&(v.operation!=='boundary'||v.automaticModel!==true||(typeof v.bundleId!=='string'||!AUTOMATIC_DESKTOP_MODEL_APPS.includes(v.bundleId))||(!namedConversation&&!mayBindOwnCodex)||Object.hasOwn(v,'selection')))
    throw Error('Codex 또는 Claude boundary에서 automaticModel=true 또는 명시적 selection 중 하나를 사용하세요.');
  // 2026-12-16 (Codex Desktop real run): an AI that sent its boundary without requestId was refused every time, so its
  // conversation never changed. The id only makes a retry find the same phase: one is derived from the boundary itself and
  // the minute it was sent, so the same boundary sent twice in that minute is still one phase and nothing is resent.
  const filled=v.operation==='boundary'&&v.requestId===undefined?{requestId:boundaryRequestId(v)}:{};
  return withProviderIds({...v,...filled,operation:'effort-'+v.operation});
}
/** The requestId of a boundary the AI sent without one: its own content and the minute, never a random id. */
export function boundaryRequestId(v:Record<string,unknown>,now=Date.now()):string{
  return 'auto_'+createHash('sha256').update(JSON.stringify([v.phase??null,v.context??null,v.bundleId??null,v.conversation??null,
    v.selection??null,v.automaticModel??null,Math.floor(now/60_000)])).digest('hex').slice(0,32);
}
/**
 * One provider, one spelling (src/computerUseEffortDesktopSelection.ts `desktopProviderId`): a boundary's
 * `selection.provider` becomes the target app's provider id (Paseo 「Claude」 → `claude`), so the task the helper reads back
 * already carries the id. A report or option has no app in it, so a name that is one provider's id or label in the table
 * becomes that id (`desktopProviderIdAnyApp`) and any other name is folded to lower case and single spaces: the host's
 * last check before a selection click compares the option's provider with the request's id exactly, so Hermes
 * 「OpenAI Codex」 named in the option has to arrive as `openai-codex` (review 2026-12-13). Anything that is not a string is
 * left for the host to reject.
 */
function withProviderIds(v:Record<string,unknown>):Record<string,unknown>{
  const fold=(value:unknown)=>typeof value==='string'?desktopProviderIdAnyApp(value)??value:value;
  const out={...v};
  if(typeof v.bundleId==='string'&&v.selection&&typeof v.selection==='object'&&!Array.isArray(v.selection))
    out.selection=desktopSelectionWithProviderId(v.bundleId,v.selection as {provider?:unknown});
  if(typeof v.provider==='string')out.provider=fold(v.provider);
  for(const key of ['screen','option'] as const){
    const inner=v[key];
    if(inner&&typeof inner==='object'&&!Array.isArray(inner)&&typeof (inner as {provider?:unknown}).provider==='string')
      out[key]={...inner,provider:fold((inner as {provider:string}).provider)};
  }
  return out;
}
const READINESS_KEYS=['control','access','restartRequired','helper','blocked','helperBlocked'];
/**
 * The part of a sidecar refusal an AI may see (src/computerUseApi.ts `data`): a known code, its own person sentence (taken
 * from this module, not the wire) and the readiness fields with plain values. Anything else is dropped.
 */
export function effortRefusalData(value:unknown):{code:EffortAttentionCode;personLine:string;readiness?:Record<string,string|boolean>}|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const v=value as Record<string,unknown>;
  if(typeof v.code!=='string'||!(EFFORT_ATTENTION_CODES as readonly string[]).includes(v.code))return undefined;
  const code=v.code as EffortAttentionCode;
  const readiness=v.readiness&&typeof v.readiness==='object'&&!Array.isArray(v.readiness)
    ?Object.fromEntries(Object.entries(v.readiness as Record<string,unknown>).filter(([k,x])=>READINESS_KEYS.includes(k)&&(typeof x==='boolean'||typeof x==='string'&&x.length<=40))) as Record<string,string|boolean>
    :undefined;
  return {code,personLine:EFFORT_ATTENTION_PERSON_LINES[code],...(readiness?{readiness}:{})};
}
