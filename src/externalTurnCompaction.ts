import {lstatSync,mkdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {externalSavedReceiptAllows,foregroundParent,withPrivateSaveStore,type ExternalSavedReceipt} from './externalCodexCompaction';
import {memorySaveSourceKey,saveDigest,saveHash,saveInteger,saveToken,type MemorySaveSource} from './memorySaveContract';
import type {AutomaticCompactionOutcome,ClaudeCompaction} from './contextCommandEvidence';

type Agent='hermes'|'agy';
export type ExternalTurnEvidence={stillCurrent:()=>boolean;readResult:(sentAt:number)=>ClaudeCompaction|null};

const CAPABILITY = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TTL = 9_000;
type Result = 'written' | 'rejected' | 'unknown';
type Offer = ExternalSavedReceipt & {capability:string;expiresAt:number;transcriptDirDigest?:string};
type Peer = {pid:number;capability:string;capturedAt:number;transcriptDirDigest?:string};
type Binding = Peer & {cwd:string;source:MemorySaveSource};


function socketFor(root:string,agent:Agent,pid:number,create=false):string|null {
  if(process.platform!=='darwin'||!saveInteger(pid)||pid<=1)return null;
  try{
    const parent=join(realpathSync(root),`ext-${agent}`);
    if(create)try{mkdirSync(parent,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    const directory=lstatSync(parent);
    if(!directory.isDirectory()||directory.uid!==process.getuid?.()||(directory.mode&0o077)!==0)return null;
    const path=join(parent,`p${pid}.sock`);
    return Buffer.byteLength(path)<104?path:null;
  }catch{return null;}
}

function offerOf(value:unknown,agent:Agent):Offer|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const offer=value as Offer;
  return Object.keys(offer).length===(agent==='agy'?9:8)
    &&(agent==='agy'?saveHash(offer.transcriptDirDigest):offer.transcriptDirDigest===undefined)&&typeof offer.requestId==='string'&&/^auto_compact_[a-f0-9]{40}$/.test(offer.requestId)
    &&saveHash(offer.sourceKey)&&saveToken(offer.providerSessionId)&&saveToken(offer.memoryId)
    &&saveInteger(offer.policyRevision)&&saveInteger(offer.compactionRevision)&&saveInteger(offer.expiresAt)
    &&typeof offer.capability==='string'&&CAPABILITY.test(offer.capability)?offer:null;
}

export function startExternalTurnCompactionListener(input:{
  appDataRoot:string;agent:Agent;capability:string;childPid:number;
  evidence:(source:MemorySaveSource,transcriptDirDigest?:string)=>ExternalTurnEvidence|null;
  submit:(sessionId:string,verify:()=>boolean,transcriptDirDigest?:string)=>Promise<Result>;
}):(()=>void)|null {
  const path=socketFor(input.appDataRoot,input.agent,process.pid,true);
  if(!path)return null;
  try{lstatSync(path);return null;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')return null;}
  const offers=new Map<string,Result>();
  let pending=false,uncertain=false;
  try{
    const server=Bun.serve({unix:path,maxRequestBodySize:4096,async fetch(request) {
      if(request.method!=='POST'||new URL(request.url).pathname!=='/compress')return new Response(null,{status:404});
      const offer=offerOf(await request.json().catch(()=>null),input.agent);
      if(!offer)return new Response(null,{status:400});
      const response=(state:Result)=>Response.json({requestId:offer.requestId,state});
      const timely=()=>offer.expiresAt>=Date.now()&&offer.expiresAt-Date.now()<=TTL;
      if(offer.capability!==input.capability||!timely())return response('rejected');
      const previous=offers.get(offer.sourceKey);
      if(previous)return response(previous);
      if(pending||uncertain)return response('rejected');
      pending=true;
      try{
        if(await foregroundParent(input.childPid)!==process.pid)return response('rejected');
        let evidence:ExternalTurnEvidence|null=null;
        const verify=()=>timely()&&withPrivateSaveStore(input.appDataRoot,db=>externalSavedReceiptAllows(db,offer,input.agent,source=>{
          evidence??=input.evidence(source,offer.transcriptDirDigest);
          return evidence?.stillCurrent()===true;
        }));
        if(!verify())return response('rejected');
        const state=await input.submit(offer.providerSessionId,verify,offer.transcriptDirDigest).catch(()=>'unknown' as const);
        if(state!=='rejected'){
          offers.set(offer.sourceKey,state);
          if(offers.size>32)offers.delete(offers.keys().next().value!);
          if(state==='unknown')uncertain=true;
        }
        return response(state);
      }catch{return response('rejected');}
      finally{pending=false;}
    }});
    return ()=>{void server.stop(true);};
  }catch{return null;}
}

/** Pass only the final turn's private launch identity from the native hook to the save callback. */
export class ExternalTurnCompactions {
  readonly #bindings=new Map<string,Binding>();
  readonly #outcomes=new Map<string,{sourceKey:string;outcome:AutomaticCompactionOutcome;read:ExternalTurnEvidence['readResult']}>();

  constructor(private readonly appDataRoot:string,private readonly agent:Agent) {}

  observe(source:MemorySaveSource,cwd:string,peer:Peer):void {
    if(source.agent!==this.agent||source.coverageKind!=='complete-turn'||!CAPABILITY.test(peer.capability)
      ||Math.abs(Date.now()-peer.capturedAt)>30_000||Math.abs(source.completedAt-peer.capturedAt)>30_000
      ||!this.socket(peer.pid)||(this.agent==='agy'?!saveHash(peer.transcriptDirDigest):peer.transcriptDirDigest!==undefined))return;
    const previous=this.#bindings.get(source.sessionId);
    if(previous&&previous.source.completedAt>source.completedAt)return;
    this.#bindings.delete(source.sessionId);
    this.#bindings.set(source.sessionId,{...peer,cwd,source});
    if(this.#bindings.size>32)this.#bindings.delete(this.#bindings.keys().next().value!);
  }

  private socket(pid:number):string|null {
    const path=socketFor(this.appDataRoot,this.agent,pid);
    if(!path)return null;
    try{const stat=lstatSync(path);return stat.isSocket()&&stat.uid===process.getuid?.()?path:null;}
    catch{return null;}
  }

  transcriptDigest(source:MemorySaveSource,cwd:string):string|undefined {
    return this.matches(source,cwd)?this.#bindings.get(source.sessionId)?.transcriptDirDigest:undefined;
  }

  matches(source:MemorySaveSource,cwd:string):boolean {
    const binding=this.#bindings.get(source.sessionId);
    return !!binding&&binding.cwd===cwd&&Date.now()-binding.capturedAt<=5*60_000
      &&memorySaveSourceKey(source)===memorySaveSourceKey(binding.source);
  }

  async compact(source:MemorySaveSource,cwd:string,evidence:ExternalTurnEvidence,policy:Pick<Offer,'policyRevision'|'compactionRevision'>,
    active:()=>boolean):Promise<Result> {
    if(!this.matches(source,cwd)||!active()||!evidence.stillCurrent())return 'rejected';
    const binding=this.#bindings.get(source.sessionId)!;
    const socket=this.socket(binding.pid);
    if(!socket)return 'rejected';
    const sourceKey=memorySaveSourceKey(source);
    const previous=this.outcome(source.sessionId);
    if(previous&&(previous.state!=='completed'||this.#outcomes.get(source.sessionId)?.sourceKey===sourceKey))return 'rejected';
    const sentAt=Date.now();
    const requestId='auto_compact_'+saveDigest([[`external-${this.agent}`,source.sessionId],source.sourceDigest,source.endByte]).slice(0,40);
    const offer:Offer={...policy,requestId,sourceKey,providerSessionId:source.sessionId,memoryId:source.memoryId,
      capability:binding.capability,expiresAt:sentAt+TTL,
      ...(binding.transcriptDirDigest?{transcriptDirDigest:binding.transcriptDirDigest}:{})};
    const entry={sourceKey,outcome:{state:'waiting',sentAt} as AutomaticCompactionOutcome,read:evidence.readResult};
    this.#outcomes.delete(source.sessionId);
    this.#outcomes.set(source.sessionId,entry);
    if(this.#outcomes.size>16)this.#outcomes.delete(this.#outcomes.keys().next().value!);
    try{
      const response=await fetch('http://localhost/compress',{unix:socket,method:'POST',body:JSON.stringify(offer),
        redirect:'error',signal:AbortSignal.timeout(TTL)});
      const reply=response.ok?await response.json() as {state?:Result;requestId?:string}:null;
      if(reply?.requestId===requestId&&['written','rejected'].includes(reply.state??'')){
        if(reply.state==='rejected'&&this.#outcomes.get(source.sessionId)===entry)this.#outcomes.delete(source.sessionId);
        return reply.state!;
      }
    }catch{/* Unknown input never authorizes a retry. */}
    return 'unknown';
  }

  outcome(sessionId:string):AutomaticCompactionOutcome|undefined {
    const entry=this.#outcomes.get(sessionId);
    if(!entry)return;
    const {sentAt}=entry.outcome,age=Date.now()-sentAt;
    if(age>10*60_000){this.#outcomes.delete(sessionId);return;}
    if(entry.outcome.state==='waiting'){
      const record=entry.read(sentAt);
      if(record)entry.outcome={state:'completed',sentAt,record};
      else if(age>=5*60_000)entry.outcome={state:'unconfirmed',sentAt};
    }
    return entry.outcome;
  }
}
