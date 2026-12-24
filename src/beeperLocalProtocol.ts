import {BeeperError,beeperId,beeperObject,beeperRevision,normalizeBeeperReply,type BeeperReply,type BeeperState} from './beeperProtocol';
export const BEEPER_ENDPOINT='/api/agent-runtime/beeper';
export const BEEPER_MAX_PROMPT_CHARS=4_000;
export interface BeeperQuestionView {
  id:string;revision:number;state:BeeperState;label:string;agent:string;prompt:string;
  options:{optionId:string;label:string}[];createdAt:number;expiresAt:number;targetId:string;sessionId:string;
}
export type BeeperLocalRequest={operation:'list'}|{operation:'reply';reply:BeeperReply}|{operation:'receipt';id:string};
export type BeeperLocalResult={questions:BeeperQuestionView[];unavailable:number}|{receipt:{id:string;revision:number;state:BeeperState}};
const states:readonly string[]=['pending','dispatching','input-sent','resolved','superseded','expired','cancelled','unknown'];
const text=(v:unknown,n:number)=>{if(typeof v!=='string'||v.length>n||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(v))throw new BeeperError('BEEPER_INVALID');return v;};
const integer=(v:unknown)=>{if(!Number.isSafeInteger(v)||(v as number)<0)throw new BeeperError('BEEPER_INVALID');return v as number;};
function state(v:unknown):BeeperState{if(typeof v!=='string'||!states.includes(v))throw new BeeperError('BEEPER_INVALID');return v as BeeperState;}
export function normalizeBeeperLocalRequest(value:unknown):BeeperLocalRequest {
  const op=(value as Record<string,unknown>)?.operation;
  if(op==='list'){beeperObject(value,['operation']);return {operation:'list'};}
  if(op==='reply'){const r=beeperObject(value,['operation','reply']);return {operation:'reply',reply:normalizeBeeperReply(r.reply)};}
  if(op==='receipt'){const r=beeperObject(value,['operation','id']);return {operation:'receipt',id:beeperId(r.id)};}
  throw new BeeperError('BEEPER_INVALID');
}
export function normalizeBeeperLocalResult(value:unknown):BeeperLocalResult {
  if(value&&typeof value==='object'&&'receipt' in value){
    const r=beeperObject(value,['receipt']),v=beeperObject(r.receipt,['id','revision','state']);
    return {receipt:{id:beeperId(v.id),revision:beeperRevision(v.revision),state:state(v.state)}};
  }
  const r=beeperObject(value,['questions','unavailable']);if(!Array.isArray(r.questions)||r.questions.length>24)throw new BeeperError('BEEPER_INVALID');
  return {unavailable:integer(r.unavailable),questions:r.questions.map(value=>{
    const v=beeperObject(value,['id','revision','state','label','agent','prompt','options','createdAt','expiresAt','targetId','sessionId']);
    if(!Array.isArray(v.options)||v.options.length>9)throw new BeeperError('BEEPER_INVALID');
    if(!['codex','claude','hermes','agy','unknown'].includes(String(v.agent)))throw new BeeperError('BEEPER_INVALID');
    return {id:beeperId(v.id),revision:beeperRevision(v.revision),state:state(v.state),label:text(v.label,500),agent:text(v.agent,20),prompt:text(v.prompt,BEEPER_MAX_PROMPT_CHARS),createdAt:integer(v.createdAt),expiresAt:integer(v.expiresAt),targetId:beeperId(v.targetId),sessionId:beeperId(v.sessionId),options:v.options.map(o=>{const p=beeperObject(o,['optionId','label']);return {optionId:beeperId(p.optionId),label:text(p.label,180)};})};
  })};
}
