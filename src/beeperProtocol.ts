/** Question replies are independent of realtime voice and never imply task completion. */
export const BEEPER_PROTOCOL = 'agentstoz-beeper-v1' as const;
export const BEEPER_MAX_ANSWER_BYTES = 2_000;
export const BEEPER_MAX_PENDING = 256;
/** Admission stops at the disk budget; unresolved records and replay fences are never silently deleted. */
export const BEEPER_MAX_RECORDS = 4_096;
export const BEEPER_MAX_TTL_MS = 24 * 60 * 60 * 1_000;
export type BeeperState = 'pending' | 'dispatching' | 'input-sent' | 'resolved' | 'superseded' | 'expired' | 'cancelled' | 'unknown';
export type BeeperAnswer = {kind:'text';text:string} | {kind:'option';optionId:string};
export interface BeeperReply {
  protocolVersion:typeof BEEPER_PROTOCOL;
  attentionRequestId:string;
  expectedRevision:number;
  responseId:string;
  answer:BeeperAnswer;
}
export class BeeperError extends Error {
  constructor(readonly code:string) {super(code);this.name='BeeperError';}
}
export function beeperId(value:unknown):string {
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{8,160}$/.test(value)||['__proto__','prototype','constructor'].includes(value))throw new BeeperError('BEEPER_INVALID');
  return value;
}
export function beeperRevision(value:unknown):number {
  if(!Number.isSafeInteger(value)||(value as number)<1)throw new BeeperError('BEEPER_INVALID');return value as number;
}
export function beeperObject(value:unknown,keys:readonly string[]):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new BeeperError('BEEPER_INVALID');
  const raw=value as Record<string,unknown>,actual=Object.keys(raw);
  if(actual.length!==keys.length||actual.some(k=>!keys.includes(k)))throw new BeeperError('BEEPER_INVALID');return raw;
}
export function normalizeBeeperReply(value:unknown):BeeperReply {
  const raw=beeperObject(value,['protocolVersion','attentionRequestId','expectedRevision','responseId','answer']);
  if(raw.protocolVersion!==BEEPER_PROTOCOL)throw new BeeperError('BEEPER_UNSUPPORTED');
  const answer=raw.answer as Record<string,unknown>;
  let parsed:BeeperAnswer;
  if(answer?.kind==='text'){
    const a=beeperObject(answer,['kind','text']);
    if(typeof a.text!=='string'||!a.text.trim()||new TextEncoder().encode(a.text).length>BEEPER_MAX_ANSWER_BYTES||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(a.text))throw new BeeperError('BEEPER_INVALID');
    parsed={kind:'text',text:a.text};
  }else if(answer?.kind==='option'){
    const a=beeperObject(answer,['kind','optionId']);parsed={kind:'option',optionId:beeperId(a.optionId)};
  }else throw new BeeperError('BEEPER_INVALID');
  return {protocolVersion:BEEPER_PROTOCOL,attentionRequestId:beeperId(raw.attentionRequestId),expectedRevision:beeperRevision(raw.expectedRevision),responseId:beeperId(raw.responseId),answer:parsed};
}
