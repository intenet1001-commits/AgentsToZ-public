import {isAbsolute} from 'node:path';
import {saveToken} from './memorySaveContract';
import type {RecoveryAgent} from './preCompactionRecovery';
export interface HermesExternalReading {pid:number;capturedAt:number;promptTokens:number;contextLength:number}
export interface HermesWorkroomReading {id:string;processGroup:number;capturedAt:number;promptTokens:number;contextLength:number}
export const AGY_OBSERVATION_CAPABILITY_ENV='AGENTSTOZ_AGY_OBSERVATION_CAPABILITY';
export const AGY_OBSERVATION_HEADER='X-AgentsToZ-Agy-Observation';
export const AGY_EXTERNAL_CAPABILITY_ENV='AGENTSTOZ_AGY_EXTERNAL_CAPABILITY';
export const AGY_EXTERNAL_PID_ENV='AGENTSTOZ_AGY_EXTERNAL_PID';
export interface AgyExternalReading {pid:number;capturedAt:number}
export interface AgyWorkroomReading {id:string;processId:number;capturedAt:number}
export interface AgyCompletedRange {startByte:number;endByte:number;digest:string}
export type AgyCompletionWitness={transcriptDirDigest:string}&({promptDigest:string;completedRange?:never}|{completedRange:AgyCompletedRange;promptDigest?:never});
export interface PreCompactionHookRequest {agent:RecoveryAgent;sessionId:string;cwd:string;event:'pre-compaction'|'periodic'|'turn-complete';workspacePaths?:string[];workroom?:HermesWorkroomReading;hermesExternal?:HermesExternalReading;agyTranscriptDirDigest?:string;agyPromptDigest?:string;agyWorkroom?:AgyWorkroomReading;agyExternal?:AgyExternalReading;agyCompletedRange?:AgyCompletedRange}
/** Hooks send metadata only. Neither source paths nor raw conversation bodies
 * are accepted. This local-only route never returns plaintext or enables saving. */
export async function readPreCompactionHookRequest(req:Request):Promise<PreCompactionHookRequest>{
  if(req.method!=='POST'||req.headers.has('origin')||req.headers.has('sec-fetch-site'))throw Error('로컬 제공자 훅만 사용할 수 있습니다.');
  const reader=req.body?.getReader();if(!reader)throw Error('훅 메타데이터가 없습니다.');
  const parts:Uint8Array[]=[];let size=0;
  try{while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>16_384){await reader.cancel();throw Error('훅 메타데이터 한도를 초과했습니다.');}parts.push(r.value);}}
  finally{reader.releaseLock();}
  const b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts))) as PreCompactionHookRequest;
  if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['agent','sessionId','cwd','event','workspacePaths','workroom','hermesExternal','agyTranscriptDirDigest','agyPromptDigest','agyWorkroom','agyExternal','agyCompletedRange'].includes(k))
    ||!['codex','claude','hermes','agy'].includes(b.agent)||!saveToken(b.sessionId)||typeof b.cwd!=='string'||b.cwd.length>4096||!isAbsolute(b.cwd)||/[\0\r\n]/.test(b.cwd)
    ||!['pre-compaction','periodic','turn-complete'].includes(b.event)||(b.event==='turn-complete'&&b.agent!=='hermes'))throw Error('훅 메타데이터가 올바르지 않습니다.');
  if(b.agent==='agy'){
    if(b.event!=='periodic'||!Array.isArray(b.workspacePaths)||b.workspacePaths.length!==1||b.workspacePaths[0]!==b.cwd)throw Error('Antigravity의 정확한 단일 작업 폴더가 필요합니다.');
  }else if(b.workspacePaths!==undefined)throw Error('예상하지 않은 작업 폴더 필드입니다.');
  if(b.agyTranscriptDirDigest!==undefined&&(b.agent!=='agy'||typeof b.agyTranscriptDirDigest!=='string'||!/^[a-f0-9]{64}$/.test(b.agyTranscriptDirDigest)))
    throw Error('Antigravity의 원본 대화 결속이 올바르지 않습니다.');
  if(b.agyPromptDigest!==undefined&&(!b.agyTranscriptDirDigest||typeof b.agyPromptDigest!=='string'||!/^[a-f0-9]{64}$/.test(b.agyPromptDigest)))
    throw Error('Antigravity의 완료 입력 결속이 올바르지 않습니다.');
  const row=b.agyCompletedRange;
  if(row!==undefined&&(!b.agyTranscriptDirDigest||b.agyPromptDigest!==undefined||b.agyWorkroom!==undefined
    ||!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(k=>!['startByte','endByte','digest'].includes(k))
    ||!Number.isSafeInteger(row.startByte)||!Number.isSafeInteger(row.endByte)||row.startByte<0||row.endByte<=row.startByte
    ||row.endByte-row.startByte>32_000||typeof row.digest!=='string'||!/^[a-f0-9]{64}$/.test(row.digest)))
    throw Error('Antigravity 데스크톱의 완료 응답 결속이 올바르지 않습니다.');
  const agy=b.agyWorkroom;
  if(agy!==undefined&&(b.agent!=='agy'||!b.agyPromptDigest||!agy||typeof agy!=='object'||Array.isArray(agy)
    ||Object.keys(agy).some(k=>!['id','processId','capturedAt'].includes(k))||!saveToken(agy.id)
    ||![agy.processId,agy.capturedAt].every(n=>Number.isSafeInteger(n)&&n>0)))throw Error('Antigravity 워크룸 실행을 확인할 수 없습니다.');
  const agyExternal=b.agyExternal;
  if(agyExternal!==undefined&&(b.agent!=='agy'||!b.agyPromptDigest||agy!==undefined||b.agyCompletedRange!==undefined
    ||!agyExternal||typeof agyExternal!=='object'||Array.isArray(agyExternal)
    ||Object.keys(agyExternal).some(k=>!['pid','capturedAt'].includes(k))
    ||!Number.isSafeInteger(agyExternal.pid)||agyExternal.pid<=1
    ||!Number.isSafeInteger(agyExternal.capturedAt)||agyExternal.capturedAt<=0))throw Error('외부 Antigravity 실행을 확인할 수 없습니다.');
  const w=b.workroom;
  if(w!==undefined&&(b.agent!=='hermes'||b.event!=='turn-complete'||!w||typeof w!=='object'||Array.isArray(w)
    ||Object.keys(w).some(k=>!['id','processGroup','capturedAt','promptTokens','contextLength'].includes(k))
    ||!saveToken(w.id)||![w.processGroup,w.capturedAt,w.promptTokens,w.contextLength].every(n=>Number.isSafeInteger(n)&&n>0)
    ||w.promptTokens>w.contextLength))throw Error('Hermes 워크룸 사용량을 확인할 수 없습니다.');
  const external=b.hermesExternal;
  if(external!==undefined&&(b.agent!=='hermes'||b.event!=='turn-complete'||w!==undefined
    ||!external||typeof external!=='object'||Array.isArray(external)
    ||Object.keys(external).some(k=>!['pid','capturedAt','promptTokens','contextLength'].includes(k))
    ||![external.pid,external.capturedAt,external.promptTokens,external.contextLength].every(n=>Number.isSafeInteger(n)&&n>0)
    ||external.pid<=1||external.promptTokens>external.contextLength))throw Error('외부 Hermes 사용량을 확인할 수 없습니다.');
  return b;
}
