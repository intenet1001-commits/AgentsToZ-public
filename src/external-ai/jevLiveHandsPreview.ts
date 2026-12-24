import type {LiveHandsTarget} from '../liveHandsPrototype';
import {validPosition,agrees,type Corner} from '../liveHandsCommand';
import type {HandsDecision} from '../liveHands';
import {decisionBeforeDeadline} from './jevDecisionDeadline';
import {sendJev} from './jevConnection';
import type {ExternalAiRuntime} from './runtime';

// The preview uses known geometry. It never sends a screenshot, real AX data, or the person's utterance.
const syntheticScene = 'A mock editor has a circle at the upper right, a square at the lower right, and a rounded rectangle at the lower left.';
const requests: Record<LiveHandsTarget,string> = {
  upper:'Point to the upper shape.',
  right:'Point to the shape at the lower right.',
  left:'Point to the shape at the lower left.',
};

export function createJevPreviewDecision(runtime: ExternalAiRuntime, send = sendJev) {
  return async (target: LiveHandsTarget, signal: AbortSignal): Promise<LiveHandsTarget | null> => {
    const answer=await choose(runtime,send,signal,'live-hands-preview','voice',syntheticScene+' '+requests[target],
      'Choose the matching shape.',{upper:'Upper circle.',right:'Lower right square.',left:'Lower left rounded rectangle.'});
    return answer?.choice===target ? target : null;
  };
}

// One closed-vocabulary answer per connection. Never keep a credential, AX element,
// grant, request or abort signal. A hit does not extend the original lifetime.
type KeyCheck={keyId:string;revision:string;checkedAt:number|null};
function sameKey(runtime:ExternalAiRuntime,check:KeyCheck){
  const ring=runtime.keyrings.jev.listSync();
  const usage=runtime.usage.jev.keyState(check.keyId);
  return ring.revision===check.revision&&ring.keys.some(k=>k.phase==='active'&&k.keyId===check.keyId)
    &&usage?.state==='ready'&&usage.checkedAt===check.checkedAt;
}
type RecentDirection = KeyCheck & {
  position:string; corner:Corner; source:'mcp'|'voice'; at:number; epoch:number;
};
const directionLifetimeMs=30_000;
const maxOwners=16;

export function createJevHandsDecision(runtime:ExternalAiRuntime,send=sendJev):HandsDecision {
  const recent=new Map<string,RecentDirection>();
  const ready=()=>runtime.effective('jev')&&runtime.hasReadyKey('jev');
  function current(d:RecentDirection,signal:AbortSignal){
    const age=runtime.now()-d.at;
    if(signal.aborted||age<0||age>=directionLifetimeMs||runtime.switches.jev.epoch()!==d.epoch||!ready())return false;
    return sameKey(runtime,d);
  }
  return {
    ready,
    paused:()=>runtime.state('jev')==='paused-after-restart',
    forget:owner=>{recent.delete(owner);},
    async resolve(position,signal,source,owner,authorized=()=>true){
      if(!validPosition(position)||signal.aborted||!authorized())return null;
      const prior=owner?recent.get(owner):undefined;
      if(prior&&prior.position===position&&prior.source===source&&current(prior,signal)){
        return {corner:prior.corner,current:()=>current(prior,signal),reused:true};
      }
      if(owner)recent.delete(owner);
      const epoch=runtime.switches.jev.epoch();
      const answer=await choose(runtime,send,signal,'live-hands',source,position,
        'Select the single corner described in Korean. Return unsure if either axis is missing.',
        {upperRight:'Top right',upperLeft:'Top left',lowerRight:'Bottom right',lowerLeft:'Bottom left'},authorized);
      if(!answer||!authorized()||!agrees(position,answer.choice))return null;
      const direction={position,corner:answer.choice,source,epoch,at:runtime.now(),...answer.check};
      if(!current(direction,signal))return null;
      if(owner){
        if(recent.size>=maxOwners)recent.delete(recent.keys().next().value!);
        recent.set(owner,direction);
      }
      return {corner:direction.corner,current:()=>current(direction,signal)};
    },
  };
}

async function choose(runtime:ExternalAiRuntime,send:typeof sendJev,signal:AbortSignal,tag:'live-hands'|'live-hands-preview',
  source:'mcp'|'voice',state:string,instructions:string,criteria:Record<string,string>,authorized:()=>boolean=()=>true){
    const selected = runtime.begin('jev',tag);
    if (!selected.ok) return null;
    const {ticket} = selected;
    const decisionSignal = AbortSignal.any([signal,ticket.signal,AbortSignal.timeout(800)]);
    const active = () => !decisionSignal.aborted && ticket.stillOn() && authorized();
    return decisionBeforeDeadline(transport(),decisionSignal);

    async function transport(){
      const at = runtime.now();
      let sent = false;
      try {
        const {revision,keys} = runtime.keyrings.jev.listSync();
        const key = keys.find(row =>
          row.phase === 'active' && runtime.usage.jev.keyState(row.keyId)?.state === 'ready');
        if (!key || !active()) return null;
        const check={keyId:key.keyId,revision,checkedAt:runtime.usage.jev.keyState(key.keyId)!.checkedAt};
        const canSend=()=>active()&&sameKey(runtime,check);
        const credential = await runtime.keyrings.jev.read(key.keyId,decisionSignal);
        if (!credential.ok || !canSend()) return null;
        const result = await send({
          service:'jev',host:runtime.specs.jev.hosts[0]!,path:'/v1/systemone',method:'POST',operation:'systemone',
          key:credential.key,signal:decisionSignal,beforeFetch:canSend,deadlineMs:800,maxBytes:8192,
          body:JSON.stringify({model:'jev-latest',state,questions:{target:{type:'choice',instructions,
            criteria:{...criteria,unsure:'No single match.'}}}}),
        });
        sent = result.ok || result.sent;
        if (sent) {
          void runtime.usage.jev.record({keyId:key.keyId,cost:1,sent,source,at}).catch(()=>{});
          const outcome = result.status === 429 ? 'rate' : result.status === 401 || result.status === 403
            ? 'rejected' : result.ok ? result.status === 200 ? 'ok' : 'http-error' : 'network';
          void runtime.audit.call({at:new Date(at).toISOString(),service:'jev',op:'systemone',keyId:key.keyId,outcome,
            status:result.status??null,cost:1,ms:Math.max(0,runtime.now()-at),bytesSent:result.sentBytes,
            masked:{},source,requestIdHash:null,tag,extra:{}}).catch(()=>{});
        }
        if (result.status === 401 || result.status === 403) void runtime.usage.jev.markKey(key.keyId,'rejected').catch(()=>{});
        if (!result.ok || result.status !== 200 || !canSend()) return null;
        const answer = (result.json as {answers?:{target?:{type?:unknown;choice?:unknown;confidence?:unknown}}}|null)?.answers?.target;
        return answer?.type === 'choice' && typeof answer.choice==='string' && Object.hasOwn(criteria,answer.choice)
          && typeof answer.confidence === 'number' && answer.confidence >= .7 && answer.confidence <= 1
          ? {choice:answer.choice,check} : null;
      } catch {
        return null;
      } finally {
        ticket.settle(sent);
      }
    }
}
