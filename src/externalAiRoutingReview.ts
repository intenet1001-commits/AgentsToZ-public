import {useLayoutEffect,useRef} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {EXTERNAL_AI_PATH,EXTERNAL_AI_SERVICES,type ExternalAiServiceId,type ExternalAiServiceView,type ExternalAiView} from './external-ai/protocol';

export type EnableWrite={service:ExternalAiServiceId;operation:'on'|'arm';args:{consentVersion:number;expectedRevision:string;expectedEpoch:number}};

export function routingView(result:ExternalAiView|null,service:ExternalAiServiceId){
  if(result?.version!==1||!Array.isArray(result.services))return;
  const rows=result.services.filter(row=>row?.service===service);
  return rows.length===1?rows[0]:undefined;
}

export function routingActive(view:ExternalAiServiceView|undefined):boolean{
  return !!view&&view.state==='on'&&view.mode==='on'&&view.armed===true&&view.hold===false&&
    view.available===true&&view.platform==='darwin'&&view.consent?.current===true&&
    view.consent.version===EXTERNAL_AI_SERVICES[view.service]?.consentVersion;
}

// The single-service account cards and the combined sheet bind the same three
// fields. No owner write may pick up a newer key list, consent or OFF epoch.
export function routingEnable(view:ExternalAiServiceView|undefined,account=false):EnableWrite|undefined{
  if(!view)return;
  const {service,epoch,revision,consent}=view;
  if(view.platform!=='darwin'||view.ownerProof!=='available'||view.available!==true||
      !Array.isArray(view.keys)||!view.keys.some(key=>key?.state==='ready')||
      typeof revision!=='string'||!/^[0-9a-f]{16}$/.test(revision)||!Number.isSafeInteger(epoch)||epoch<0||
      !consent||consent.version!==EXTERNAL_AI_SERVICES[service]?.consentVersion||typeof consent.current!=='boolean')return;
  const args={consentVersion:consent.version,expectedRevision:revision,expectedEpoch:epoch};
  // On the Jev account card, a restart can be masked by a separate availability
  // issue. Owner-verified arm is also the existing way to clear a keychain hold.
  const held=account&&service==='jev'&&view.state==='key-unavailable'&&view.hold===true;
  if(view.hold!==false&&!held)return;
  if(view.mode==='on'&&view.armed===false&&consent.current&&
    (view.state==='paused-after-restart'||held||account&&service==='jev'&&['network-override','cap'].includes(view.state))){
    return {service,operation:'arm',args};
  }
  if((view.state==='off'&&view.armed===false&&(view.mode===null||view.mode==='off'))||
     (view.state==='needs-consent'&&view.mode==='on'&&!consent.current))return {service,operation:'on',args};
}

// A read can suppress a prompt. It cannot grant permission, insert a new
// operation, or replace the arguments the person reviewed. The native signer
// and sidecar still validate all submitted changes.
export function reviewRouting(writes:EnableWrite[],result:ExternalAiView|null,account=false){
  const pending:EnableWrite[]=[];
  const already:ExternalAiServiceId[]=[];
  for(const write of writes){
    const view=routingView(result,write.service);
    if(routingActive(view)){already.push(write.service);continue;}
    const next=routingEnable(view,account);
    if(!next||next.operation!==write.operation||next.args.expectedEpoch!==write.args.expectedEpoch||
      next.args.expectedRevision!==write.args.expectedRevision||next.args.consentVersion!==write.args.consentVersion){
      return {changed:true,pending:[],already};
    }
    pending.push(write);
  }
  return {changed:false,pending,already};
}

export function useRoutingReview(visible=true){
  const reading=useRef<AbortController|null>(null);
  useLayoutEffect(()=>()=>reading.current?.abort(),[visible]);
  return async(writes:EnableWrite[],account=false)=>{
    if(!visible||reading.current)return null;
    const controller=new AbortController();
    reading.current=controller;
    try{
      const result=await terminalLocalRequest(EXTERNAL_AI_PATH,{},controller.signal).catch(()=>null);
      return controller.signal.aborted?null:reviewRouting(writes,result,account);
    }finally{
      reading.current=null;
    }
  };
}
