import {normalizeOpsReceipt,OPS_REQUEST_MAX_TEXT_BYTES,type OpsRequestReceipt} from './opsRequestProtocol';

/**
 * 「아젠투지 대화」's own room (2026-11-08, 「1호만 이렇게」 · 「1호는 왜그렇지」): the tasks other devices gave this Mac.
 * Read from this Mac's encrypted receiving ledger (src/opsRequestStore.ts) on the UI-only control route; nothing here
 * is sent to another device, and a task's capability never leaves the host.
 */
export interface OpsReceivedRequest {
  requestId:string;
  /** The asking device's community name, or a phone's. Empty when the ledger no longer holds it. */
  from:string;
  via:'community'|'mobile';
  text:string;
  receipt:OpsRequestReceipt;
  /** Gave the queue back after an hour without output; its CLI may still be open. */
  abandoned?:true;
}
/** The newest rows the room shows; the ledger holds up to 1,000 live rows. */
export const OPS_RECEIVED_LIMIT=100;

const bytes=(value:string)=>new TextEncoder().encode(value).length;
/** The window's reading of one answer: a malformed row is dropped, never shown half-read. */
export function normalizeOpsReceived(value:unknown):OpsReceivedRequest[]{
  const rows=(value as {requests?:unknown}|null)?.requests;
  if(!Array.isArray(rows))return [];
  return rows.slice(-OPS_RECEIVED_LIMIT).flatMap((item:any):OpsReceivedRequest[]=>{
    try{
      if(!item||typeof item!=='object'||Array.isArray(item))return [];
      const receipt=normalizeOpsReceipt(item.receipt);
      if(item.requestId!==receipt.requestId||typeof item.text!=='string'||bytes(item.text)>OPS_REQUEST_MAX_TEXT_BYTES
        ||typeof item.from!=='string'||item.from.length>120||!['community','mobile'].includes(item.via)||item.abandoned!==undefined&&item.abandoned!==true)return [];
      return [{requestId:receipt.requestId,from:item.from,via:item.via,text:item.text,receipt,...(item.abandoned?{abandoned:true as const}:{})}];
    }catch{return [];}
  });
}

/**
 * The `ops-received` read's only input: the `rev` of the page the window already shows (2026-11-08). `undefined` when
 * there is none, `null` when the body carries anything else (the route refuses it).
 */
export function opsReceivedRev(body:unknown):string|undefined|null{
  const v=body as {[key:string]:unknown}|null;
  if(!v||typeof v!=='object'||Array.isArray(v)||v.operation!=='ops-received'||Object.keys(v).some(k=>k!=='operation'&&k!=='rev'))return null;
  if(v.rev===undefined)return undefined;
  return typeof v.rev==='string'&&/^[0-9a-f]{64}$/.test(v.rev)?v.rev:null;
}
