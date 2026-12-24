import {isDeepStrictEqual} from 'node:util';
import {join} from 'node:path';
import {fenceFileSignature,scopeFenceReadable} from './effortScopeFence';
import {readLocalPaseoThinkingReceipt,readLocalPaseoThinkingTitle,runLocalPaseoThinkingCommand,type PaseoEffortProvider,type PaseoReceiptReadback,type PaseoThinkingOutcome} from './computerUseEffortPaseoNative';
import {createPaseoThinkingReceiptStore,type PaseoThinkingReceipt} from './computerUseEffortPaseoReceipts';
import type {BindCodexDesktopTurn,CodexDesktopTurnBinding,CodexTurnReadback} from './computerUseEffortCodexTurn';

type Tier='low'|'medium'|'high';
type Pair={model:string;effort:string};
export type PaseoNativeJob={id:string;title:string;tier:Tier;selfAgentId?:string;modelId?:string;provider?:PaseoEffortProvider;active:()=>boolean;previousOwnEffort:(turnAt:number,pair:Pair)=>boolean};
type Confirmation={model:string;modelId:string;previous:string;previousModel?:string;effort:Tier;effective:string|null;readNext?:()=>CodexTurnReadback};
export type PaseoNativeJobResult=
  | {state:'fallback'|'scope-changed';reason:string}
  | {state:'unknown';reason:string;receiptId?:string}
  | {state:'held';reason:string}
  | {state:'done';confirmed:Confirmation;write:boolean;receiptId?:string};
export interface PaseoNativeExecutor {
  title(id:string):Promise<string|null>;
  execute(job:PaseoNativeJob):Promise<PaseoNativeJobResult>;
  reconcile(title:string,jobId:string):Promise<Confirmation|null>;
  screenBlocked?(title:string):boolean;
}

export function createPaseoNativeExecutor(options:{
  home:string;receiptPath:string;bind:BindCodexDesktopTurn;authorize:()=>Promise<boolean>;now?:()=>number;
  run?:typeof runLocalPaseoThinkingCommand;read?:typeof readLocalPaseoThinkingReceipt;
}):PaseoNativeExecutor {
  const store=createPaseoThinkingReceiptStore(options.receiptPath);
  const now=options.now??Date.now,run=options.run??runLocalPaseoThinkingCommand,read=options.read??readLocalPaseoThinkingReceipt;
  const config=join(options.home,'config.json');
  const signature=()=>fenceFileSignature(config);
  const readable=(value:ReturnType<typeof signature>)=>scopeFenceReadable({takenAt:now(),globals:{paseo:value}}).readable;
  let busy=false;
  const held=(reason:string):PaseoNativeJobResult=>({state:'held',reason});
  const unknown={state:'unknown',reason:'write-outcome-unknown'} as const;

  function settleObserved(receipt:PaseoThinkingReceipt,outcome:PaseoReceiptReadback):Confirmation|null{
    if(outcome.state!=='observed')return null;
    if(!store.settle(receipt))return null;
    const modelId=receipt.requestedModel??receipt.model;
    return {model:modelId,modelId,previous:receipt.previous,effort:receipt.requested,effective:outcome.effective,
      ...(receipt.requestedModel?{previousModel:receipt.model}:{})};
  }

  return {
    title:id=>readLocalPaseoThinkingTitle(options.home,id),
    screenBlocked:title=>{
      try{return store.pending().some(receipt=>receipt.title===title);}
      catch{return true;}
    },
    async execute(job){
      if(busy)return held('native-in-use');
      busy=true;
      let pending:PaseoThinkingReceipt|undefined;
      let persisted=false;
      try{
        const existing=store.pending();
        const previous=existing.find(row=>row.title===job.title||row.agentId===job.selfAgentId);
        if(previous){
          if(previous.title!==job.title||(job.selfAgentId&&previous.agentId!==job.selfAgentId))return held('target-unconfirmed');
          const observed=await read(options.home,previous);
          const confirmed=settleObserved(previous,observed);
          return confirmed?{state:'done',confirmed,write:false,receiptId:previous.requestId}
            :{...unknown,reason:observed.state==='partial'?'paseo-pair-partial':unknown.reason,receiptId:previous.requestId};
        }
        const before=signature();
        if(!readable(before))return held('scope-unconfirmed');
        let binding:CodexDesktopTurnBinding|undefined;
        let readNext:Confirmation['readNext'];
        let fenceMoved=false;
        const outcome:PaseoThinkingOutcome=await run(options.home,{title:job.title,effort:job.tier,selfAgentId:job.selfAgentId,
          ...(job.modelId?{modelId:job.modelId}:{}),...(job.provider?{provider:job.provider}:{})},{
          active:job.active,
          authorize:options.authorize,
          runtime:async agent=>{
            const proof=await options.bind(job.title,{effort:job.tier,modelId:job.modelId??agent.model??undefined});
            if(typeof proof==='string'||proof.sessionId!==agent.sessionId)return null;
            binding=proof;
            return proof.starting;
          },
          previousOwnEffort:(agent,effort)=>!!binding&&job.previousOwnEffort(binding.starting.observedAt,{model:agent.model??'',effort}),
          recordPending:(change,previous)=>{
            if(!isDeepStrictEqual(before,signature())){fenceMoved=true;return false;}
            readNext=binding?.mark()??undefined;
            if(!readNext)return false;
            pending={...change,requestId:job.id,previous,startedAt:now()};
            persisted=store.reserve(pending);
            return persisted;
          },
        });
        if(fenceMoved||persisted&&!isDeepStrictEqual(before,signature())){
          // Keep an uncertain receipt even when the file guard stopped future changes.
          if(outcome.state==='confirmed'&&persisted&&pending)store.settle(pending);
          return {state:'scope-changed',reason:'paseo-config-changed'};
        }
        if(outcome.state==='unknown')return outcome.partial?{...unknown,reason:'paseo-pair-partial'}:unknown;
        if(outcome.state==='not-sent'){
          if(outcome.reason==='daemon-unreadable'&&!persisted&&!existing.length)return {state:'fallback',reason:outcome.reason};
          return held(outcome.reason);
        }
        if(persisted&&pending&&!store.settle(pending))return unknown;
        return {state:'done',write:outcome.write,confirmed:{
          model:outcome.label,modelId:outcome.change.requestedModel??outcome.change.model,previous:pending?.previous??outcome.change.requested,
          ...(outcome.change.requestedModel?{previousModel:outcome.change.model}:{}),
          effort:outcome.change.requested,effective:outcome.effective,readNext,
        }};
      }catch{
        return persisted?unknown:held('receipt-unavailable');
      }finally{busy=false;}
    },
    async reconcile(title,jobId){
      if(busy)return null;
      busy=true;
      try{
        const receipt=store.pending().find(row=>row.title===title&&row.requestId===jobId);
        return receipt?settleObserved(receipt,await read(options.home,receipt)):null;
      }catch{return null;}
      finally{busy=false;}
    },
  };
}
