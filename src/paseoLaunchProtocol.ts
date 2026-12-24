import {paseoProviderId} from './computerUseEffortDesktopSelection';
export const PASEO_SERVER_ID=/^srv_[A-Za-z0-9_-]{6,96}$/;
export const PASEO_AGENT_ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export type PaseoChatReceipt = {serverId:string;agentId:string};
export function parsePaseoChatReceipt(value:unknown):PaseoChatReceipt|null {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2
    ||!('serverId' in value)||typeof value.serverId!=='string'||!PASEO_SERVER_ID.test(value.serverId)
    ||!('agentId' in value)||typeof value.agentId!=='string'||!PASEO_AGENT_ID.test(value.agentId))return null;
  return {serverId:value.serverId,agentId:value.agentId};
}

export const PASEO_OPTION_ID=/^[A-Za-z0-9_.:/@-]{1,160}$/;
export const PASEO_WORKSPACE_ID=/^wks_[A-Za-z0-9_-]{1,96}$/;
export const PASEO_LAUNCH_SCOPE='paseo-remote-launch-v1';
const registrationId=/^[A-Za-z0-9_-]{1,160}$/;
const providerId=/^[a-z0-9][a-z0-9._-]{0,79}$/;
const requestId=/^[A-Za-z0-9_-]{8,128}$/;
const controlCharacters=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export interface PaseoLaunchRoute {
  serverId:string;
  registrationId:string;
  workspaceId:string;
}

export type PaseoLaunchRequest=
  | {operation:'list'}
  | ({operation:'models';provider:string}&PaseoLaunchRoute)
  | ({operation:'launch';provider:string;model:string;instruction:string;requestId:string;effort?:string;planMode?:true}&PaseoLaunchRoute)
  | ({operation:'receipt';requestId:string}&PaseoLaunchRoute)
  | ({operation:'result';requestId:string}&PaseoLaunchRoute)
  | ({operation:'answer';requestId:string;questionRef:string;selections:number[]}&PaseoLaunchRoute);

// Paseo's model catalog allows 90 seconds for a cold provider startup.
export const PASEO_LAUNCH_TIMEOUT_MS = {
  list: 10_000,
  models: 105_000,
  launch: 120_000,
  receipt: 20_000,
  result: 20_000,
  answer: 20_000,
} satisfies Record<PaseoLaunchRequest['operation'], number>;

export class PaseoLaunchError extends Error {
  constructor(message:string,readonly code='PASEO_LAUNCH_INVALID',readonly status=400){super(message);}
}

export function parsePaseoLaunchRequest(raw:unknown):PaseoLaunchRequest {
  const invalid=()=>new PaseoLaunchError('Paseo 동작과 등록 호스트·작업공간 ID를 확인하세요.');
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw invalid();
  const value=raw as Record<string,unknown>;
  const {operation,serverId,workspaceId,model,effort,planMode}=value;
  // Paseo's own id or the label it shows (「Claude」 → `claude`): the daemon answers with the id, and a request that said the
  // label was refused as an invalid route (2026-12-13). Another provider's name stays another provider.
  const provider=typeof value.provider==='string'?paseoProviderId(value.provider)??value.provider:value.provider;
  const registration=value.registrationId, id=value.requestId;
  const only=(keys:string[])=>Object.keys(value).every(key=>keys.includes(key));
  if(operation==='list'&&only(['operation']))return {operation};
  const routeFields=['operation','serverId','registrationId','workspaceId'];
  if(typeof serverId!=='string'||!PASEO_SERVER_ID.test(serverId)
    ||typeof workspaceId!=='string'||!PASEO_WORKSPACE_ID.test(workspaceId)
    ||typeof registration!=='string'||!registrationId.test(registration))throw invalid();
  const route={serverId,workspaceId,registrationId:registration};
  if((operation==='receipt'||operation==='result')&&only([...routeFields,'requestId'])&&typeof id==='string'&&requestId.test(id))
    return {operation,...route,requestId:id};
  if(operation==='answer'&&only([...routeFields,'requestId','questionRef','selections'])&&typeof id==='string'&&requestId.test(id)
    &&typeof value.questionRef==='string'&&/^[a-f0-9]{64}$/.test(value.questionRef)&&Array.isArray(value.selections)
    &&value.selections.length>=1&&value.selections.length<=4&&value.selections.every(i=>Number.isInteger(i)&&i>=1&&i<=8))
    return {operation,...route,requestId:id,questionRef:value.questionRef,selections:[...value.selections]};
  if(typeof provider!=='string'||!providerId.test(provider))throw invalid();
  if(operation==='models'&&only([...routeFields,'provider']))return {operation,...route,provider};
  const instruction=typeof value.instruction==='string'?value.instruction.replace(/\r\n?/g,'\n').trim():'';
  if(operation!=='launch'||!only([...routeFields,'provider','model','effort','planMode','requestId','instruction'])
    ||typeof id!=='string'||!requestId.test(id)||typeof model!=='string'||!PASEO_OPTION_ID.test(model)
    ||effort!==undefined&&(typeof effort!=='string'||!PASEO_OPTION_ID.test(effort))
    ||planMode!==undefined&&(provider!=='codex'||planMode!==true)
    ||!instruction||instruction.startsWith('!')||controlCharacters.test(instruction)||new TextEncoder().encode(instruction).byteLength>8_192)throw invalid();
  return {operation,...route,provider,model,instruction,requestId:id,...(typeof effort==='string'?{effort}:{}),...(planMode===true?{planMode:true as const}:{})};
}
