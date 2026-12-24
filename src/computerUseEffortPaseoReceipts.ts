import {randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,lstatSync,openSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {readLocalMetadataFile} from './localMetadataFile';
import type {ReceiptBinding} from './computerUseEffortPaseoNative';

export type PaseoThinkingReceipt=ReceiptBinding&{requestId:string;previous:string;startedAt:number};
const MAX_PENDING=24,FILE_BYTES=24*1024;
const receiptKeys=['agentId','model','previous','requestId','requested','serverId','sessionId','startedAt','title'];
const id=(value:unknown)=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
const modelId=(value:unknown)=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value);
function valid(value: unknown): value is PaseoThinkingReceipt {
  if(!value||typeof value!=='object')return false;
  const fields=Object.keys(value).sort().join(',');
  const r=value as PaseoThinkingReceipt;
  const expected=[...receiptKeys];
  if(r.provider!==undefined){
    if(r.provider!=='codex')return false;
    expected.push('provider');
  }
  if(r.requestedModel!==undefined){
    if(!modelId(r.requestedModel)||r.requestedModel===r.model)return false;
    expected.push('requestedModel');
  }
  if(fields!==expected.sort().join(','))return false;
  return id(r.agentId)&&id(r.serverId)&&id(r.sessionId)&&id(r.requestId)&&modelId(r.model)&&id(r.previous)
    &&typeof r.title==='string'&&r.title.length>0&&r.title.length<=300&&r.title===r.title.trim()
    &&['low','medium','high'].includes(r.requested)&&Number.isSafeInteger(r.startedAt)&&r.startedAt>0;
}

/** Owned by the app-data host lease. Receipt intents survive daemon and sidecar restarts. */
export function createPaseoThinkingReceiptStore(file: string) {
  const read=():PaseoThinkingReceipt[]=>{
    try{if(!lstatSync(file).isFile())throw Error('Paseo receipt storage is not a regular file');}
    catch(e){
      if((e as NodeJS.ErrnoException).code==='ENOENT')return [];
      throw e;
    }
    const raw=readLocalMetadataFile(file,FILE_BYTES);
    if(!raw)throw Error('Paseo receipt storage is unreadable');
    const doc=JSON.parse(raw);
    if(doc?.version!==1||!Array.isArray(doc.pending)||doc.pending.length>MAX_PENDING||!doc.pending.every(valid)
      ||new Set(doc.pending.map((receipt:PaseoThinkingReceipt)=>receipt.agentId)).size!==doc.pending.length
      ||new Set(doc.pending.map((receipt:PaseoThinkingReceipt)=>receipt.requestId)).size!==doc.pending.length)
      throw Error('Paseo receipt storage has invalid data');
    return doc.pending;
  };
  const write=(pending:PaseoThinkingReceipt[])=>{
    const data=JSON.stringify({version:1,pending})+'\n';
    if(Buffer.byteLength(data)>FILE_BYTES)throw Error('Paseo receipt storage is full');
    const temp=file+'.'+randomUUID();
    try{
      const fd=openSync(temp,'wx',0o600);
      try{writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}
      renameSync(temp,file);
      const dir=openSync(dirname(file),'r');
      try{fsyncSync(dir);}finally{closeSync(dir);}
    }finally{rmSync(temp,{force:true});}
  };
  return {
    pending:read,
    reserve(receipt:PaseoThinkingReceipt):boolean{
      if(!valid(receipt))throw Error('Paseo receipt identity is invalid');
      const pending=read();
      if(pending.length>=MAX_PENDING||pending.some(item=>item.agentId===receipt.agentId||item.requestId===receipt.requestId))return false;
      write([...pending,receipt]);return true;
    },
    settle(expected:PaseoThinkingReceipt):boolean{
      if(!valid(expected))return false;
      const pending=read();
      const match=pending.find(item=>item.agentId===expected.agentId&&item.requestId===expected.requestId);
      if(!match||match.provider!==expected.provider||match.requestedModel!==expected.requestedModel
        ||Object.keys(match).some(key=>match[key as keyof PaseoThinkingReceipt]!==expected[key as keyof PaseoThinkingReceipt]))return false;
      write(pending.filter(item=>item!==match));return true;
    },
  };
}
