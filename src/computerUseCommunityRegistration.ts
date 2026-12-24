import {communityControlFailureText,communityFailureVariant,communityStageFailureCode,COMMUNITY_CONTROL_FALLBACK_TEXT,type CommunityControlStage} from './communityControlFailure';

/**
 * The 「커뮤니티 기능 등록」 card of 컴퓨터 유즈 (2026-11-06). Until then it always said 「등록 창에서 확인」 and sent the person to
 * the Viewer, though this sidecar reads the same registration on every remote computer use call: this Mac's current
 * 「에이전트 통신」 authorization from Control and the community directory of Macs that hold it. Display evidence only — every
 * remote call still reads both again and refuses on its own.
 *
 * - ready: this Mac's registration is installed in Control and approved for the feature; `otherMacs` counts the other
 *   registered Macs it can reach (0 is a real answer: register the other Mac).
 * - refused: a gate said no (connection turned off here, not registered, feature not approved…); `message` is the same
 *   sentence a remote call would say for that code.
 * - unreachable: the approval server or the directory did not answer, which proves nothing either way.
 */
export type ComputerUseCommunityRegistration=
  |{state:'ready';otherMacs:number}
  |{state:'refused'|'unreachable';code:string;message:string}
  |{state:'unknown'};

export interface ComputerUseCommunityRegistrationIdentity{
  currentAuthorization(purpose:'agent'):Promise<{body:{agentDeviceId:string}}>;
  directory(purpose:'agent'):Promise<ReadonlyArray<{body:{agentDeviceId:string}}>>;
}

/** Codes that mean "could not ask", not "asked and refused". */
const UNREACHABLE=new Set(['COMMUNITY_ACCESS_UNAVAILABLE','COMMUNITY_RELAY_UNREACHABLE','COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE']);

class StageFailure{constructor(readonly stage:CommunityControlStage,readonly error:unknown){}}
async function stage<T>(name:CommunityControlStage,read:()=>Promise<T>):Promise<T>{
  try{return await read();}catch(error){throw new StageFailure(name,error);}
}

export async function readComputerUseCommunityRegistration(identity:ComputerUseCommunityRegistrationIdentity):Promise<ComputerUseCommunityRegistration>{
  try{
    const own=await stage('authorization',()=>identity.currentAuthorization('agent'));
    const peers=await stage('directory',()=>identity.directory('agent'));
    const others=new Set(peers.map(peer=>peer.body.agentDeviceId).filter(id=>typeof id==='string'&&id!==own.body.agentDeviceId));
    return {state:'ready',otherMacs:others.size};
  }catch(failure){
    const code=failure instanceof StageFailure?communityStageFailureCode(failure.stage,failure.error):'COMMUNITY_COMPONENT_CONTEXT_INVALID';
    const variant=failure instanceof StageFailure?communityFailureVariant(failure.error):undefined;
    const message=communityControlFailureText(code,'agent',variant)??COMMUNITY_CONTROL_FALLBACK_TEXT;
    return {state:UNREACHABLE.has(code)?'unreachable':'refused',code,message};
  }
}

/**
 * The panel asks for status every few seconds; the directory is a network read. A result is reused for `ttlMs`, one read
 * runs at a time, and a read slower than `timeoutMs` answers `unknown` for now (it still finishes and fills the cache).
 */
export function createComputerUseCommunityRegistrationReader(identity:ComputerUseCommunityRegistrationIdentity|undefined,
  options:{now?:()=>number;ttlMs?:number;timeoutMs?:number}={}):()=>Promise<ComputerUseCommunityRegistration>{
  const now=options.now??Date.now,ttlMs=options.ttlMs??30_000,timeoutMs=options.timeoutMs??3_000;
  let cached:{value:ComputerUseCommunityRegistration;at:number}|null=null,inFlight:Promise<ComputerUseCommunityRegistration>|null=null;
  return async()=>{
    if(!identity)return {state:'unknown'};
    if(cached&&now()-cached.at<ttlMs&&now()>=cached.at)return cached.value;
    inFlight??=readComputerUseCommunityRegistration(identity).then(value=>{cached={value,at:now()};return value;}).finally(()=>{inFlight=null;});
    let timer:ReturnType<typeof setTimeout>|undefined;
    const late=new Promise<ComputerUseCommunityRegistration>(resolve=>{timer=setTimeout(()=>resolve({state:'unknown'}),timeoutMs);});
    try{return await Promise.race([inFlight,late]);}finally{clearTimeout(timer);}
  };
}
