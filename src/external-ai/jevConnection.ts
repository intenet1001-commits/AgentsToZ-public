import {createHash} from 'node:crypto';
import {externalAiSend} from './egress';
import {EXTERNAL_AI_SERVICES} from './protocol';
import type {ExternalAiServiceAdapter} from './runtime';

const testRequest=JSON.stringify({
  model:'jev-latest',
  state:'The sample text contains the word blue.',
  questions:{connection:{type:'noul',instructions:'Does the sample text contain the word blue?'}},
});

/** Both the connection probe and effort routing use the same TypeSafe credential and endpoint. */
export function createJevSender(send=externalAiSend,now=Date.now):typeof externalAiSend {
  let waitUntil=0;
  let limitedKey='';
  return async request=>{
    const keyId=createHash('sha256').update(request.key).digest('hex');
    if(now()<waitUntil&&limitedKey===keyId)return {ok:false,failure:'gate-closed',sent:false,sentBytes:0};
    const result=await send(request);
    if(result.ok&&result.status===429&&result.retryAfterSeconds!==null&&result.retryAfterSeconds>0){
      waitUntil=Math.max(limitedKey===keyId?waitUntil:0,now()+result.retryAfterSeconds*1000);
      limitedKey=keyId;
    }
    return result;
  };
}

export const sendJev=createJevSender();

export function createJevConnectionAdapter(send=sendJev):ExternalAiServiceAdapter {
  return {
    credentialSetupAvailable:true,
    async checkKey(key,signal) {
      const result=await send({
        service:'jev',host:EXTERNAL_AI_SERVICES.jev.hosts[0]!,
        path:'/v1/systemone',method:'POST',operation:'check',
        key,body:testRequest,signal,deadlineMs:12_000,maxBytes:8192,
        beforeFetch:()=>!signal.aborted,
      });
      if(!result.ok)return 'unknown';
      if(result.status===401||result.status===403)return 'rejected';
      if(result.status!==200||!result.json||typeof result.json!=='object')return 'unknown';
      const body=result.json as {model?:unknown;answers?:{connection?:{type?:unknown;noul?:unknown}}};
      const answer=body.answers?.connection;
      return typeof body.model==='string'&&body.model.length>0&&answer?.type==='noul'
        &&typeof answer.noul==='number'&&Number.isFinite(answer.noul)&&answer.noul>=0&&answer.noul<=1
        ?'ready':'unknown';
    },
  };
}
