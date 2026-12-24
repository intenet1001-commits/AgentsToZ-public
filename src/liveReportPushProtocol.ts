export type LiveReportPushRequest={operation:'status'|'prepare'|'disable'}|{operation:'enable';nonce:string;deviceKey:string;signature:string};
export type LiveReportPushStatus={state:'disabled'|'unavailable'}|{state:'enabled';mac:string}|{state:'challenge';mac:string;nonce:string};

const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const bad=():never=>{throw Error('라이브 푸시 연결 정보를 확인하세요.');};

export function normalizeLiveReportPushRequest(value:unknown):LiveReportPushRequest{
 if(!record(value))return bad();
 if(Object.keys(value).length===1&&(value.operation==='status'||value.operation==='prepare'||value.operation==='disable'))return {operation:value.operation};
 if(Object.keys(value).length!==4||value.operation!=='enable'||!digest(value.nonce)||typeof value.deviceKey!=='string'||!/^04[0-9a-f]{128}$/.test(value.deviceKey)
  ||typeof value.signature!=='string'||!/^[0-9a-f]{128}$/.test(value.signature))return bad();
 return {operation:'enable',nonce:value.nonce,deviceKey:value.deviceKey,signature:value.signature};
}

export function normalizeLiveReportPushStatus(value:unknown):LiveReportPushStatus{
 if(!record(value))return bad();
 if(Object.keys(value).length===1&&(value.state==='disabled'||value.state==='unavailable'))return {state:value.state};
 if(Object.keys(value).length===2&&value.state==='enabled'&&digest(value.mac))return {state:'enabled',mac:value.mac};
 if(Object.keys(value).length===3&&value.state==='challenge'&&digest(value.mac)&&digest(value.nonce))return {state:'challenge',mac:value.mac,nonce:value.nonce};
 return bad();
}

export const livePushBindingMessage=(mac:string,nonce:string)=>`AgentsToZ Live push binding v1\n${mac}\n${nonce}`;
