import {Database,constants} from 'bun:sqlite';
import {lstatSync,mkdirSync,realpathSync} from 'node:fs';
import {basename,isAbsolute,join} from 'node:path';
import {claudeSavedTail,type ExternalClaudeCompactionBinding,type ExternalCodexCompactionBinding,type SavedCompactionProof} from './automaticSavedCompaction';
import type {AutomaticCompactionOutcome} from './contextCommandEvidence';
import {automaticMemoryObservationBoundary,automaticMemoryOwns,readAutomaticMemoryPolicy} from './memorySaveAutomaticPolicy';
import {canonicalSaveSource,memorySaveSourceKey,saveDigest,saveHash,saveInteger,saveToken,type MemorySaveSource} from './memorySaveContract';

type ExternalAgent='codex'|'claude';
type Result='written'|'rejected'|'unknown';
type Request={
  requestId:string;sourceKey:string;providerSessionId:string;path:string;
  memoryId:string;policyRevision:number;compactionRevision:number;expiresAt:number;
  dev:number;ino:number;size:number;mtimeMs:number;ctimeMs:number;launcherId?:string;
};
const ttl=(agent:ExternalAgent)=>agent==='claude'?6500:4000;
const stanza='/compact';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const socketPath=(directory:string,pid:number)=>join(directory,`p${pid}.sock`);

function directory(appDataRoot:string,agent:ExternalAgent,create=false):string|null{
  if(process.platform!=='darwin')return null;
  try{
    const path=join(realpathSync(appDataRoot),agent==='claude'?'ext-claude':'ext-codex');
    if(create)try{mkdirSync(path,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    const info=lstatSync(path);
    if(!info.isDirectory()||info.uid!==process.getuid?.()||(info.mode&0o077)!==0)return null;
    return path;
  }catch{return null;}
}

function requestOf(value:unknown,agent:ExternalAgent):Request|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const p=value as Request;
  return Object.keys(p).length===(agent==='claude'?14:13)&&typeof p.requestId==='string'&&/^auto_compact_[a-f0-9]{40}$/.test(p.requestId)
    &&typeof p.providerSessionId==='string'&&uuid.test(p.providerSessionId)&&typeof p.path==='string'
    &&isAbsolute(p.path)&&p.path.length<=1024&&!/[\r\n\0]/.test(p.path)
    &&(agent==='claude'?basename(p.path)===`${p.providerSessionId}.jsonl`&&typeof p.launcherId==='string'&&uuid.test(p.launcherId)
      :p.path.endsWith(`-${p.providerSessionId}.jsonl`)&&p.launcherId===undefined)
    &&saveHash(p.sourceKey)&&saveToken(p.memoryId)&&saveInteger(p.policyRevision)&&saveInteger(p.compactionRevision)
    &&saveInteger(p.expiresAt)&&saveInteger(p.dev)&&saveInteger(p.ino)&&saveInteger(p.size)
    &&Number.isFinite(p.mtimeMs)&&Number.isFinite(p.ctimeMs)?p:null;
}

function currentFile(p:Request):boolean{
  try{
    const f=lstatSync(p.path);
    return f.isFile()&&f.nlink===1&&realpathSync(p.path)===p.path&&f.dev===p.dev&&f.ino===p.ino
      &&f.size===p.size&&f.mtimeMs===p.mtimeMs&&f.ctimeMs===p.ctimeMs;
  }catch{return false;}
}

/** The exact saved file must have one Codex writer, in the foreground of its own PTY. */
async function foregroundWriter(path:string):Promise<{pid:number;ppid:number}|null>{
  try{
    const subprocess=Bun.spawn(['/usr/sbin/lsof','-nP','-Fpcfa','--',path],{
      stdout:'pipe',stderr:'ignore',signal:AbortSignal.timeout(1200),
    });
    const [code,output]=await Promise.all([subprocess.exited,new Response(subprocess.stdout).text()]);
    if(code!==0||output.length>32*1024)return null;
    const writers=output.split(/(?=^p\d+$)/m).flatMap(record=>{
      const pid=/^p(\d+)$/m.exec(record)?.[1];
      return pid&&/^a[wu]$/m.test(record)?[{pid:Number(pid),codex:/^ccodex$/m.test(record)}]:[];
    });
    if(writers.length!==1||!writers[0]!.codex)return null;
    const {pid}=writers[0]!;
    const ppid=await foregroundParent(pid);
    return ppid===null?null:{pid,ppid};
  }catch{return null;}
}

export async function foregroundParent(pid:number):Promise<number|null>{
  try{
    const process=Bun.spawn(['/bin/ps','-p',String(pid),'-o','ppid=,pgid=,tpgid='],{
      stdout:'pipe',stderr:'ignore',signal:AbortSignal.timeout(500),
    });
    const [status,row]=await Promise.all([process.exited,new Response(process.stdout).text()]);
    const [ppid,group,foreground]=row.trim().split(/\s+/).map(Number);
    return status===0&&ppid!==undefined&&ppid>1&&group===pid&&foreground===pid?ppid:null;
  }catch{return null;}
}

/** Recheck the durable saved turn and consent just before touching the terminal. */
export type ExternalSavedReceipt=Pick<Request,'requestId'|'sourceKey'|'providerSessionId'|'memoryId'|'policyRevision'|'compactionRevision'>;
export function externalSavedReceiptAllows(db:Database,p:ExternalSavedReceipt,agent:ExternalAgent|'hermes'|'agy',
  verify:(source:MemorySaveSource)=>boolean):boolean {
  try{return db.transaction(()=>{
    const policy=readAutomaticMemoryPolicy(db);
    const agentEnabledAt=agent==='hermes'?policy.hermesEnabledAt:agent==='agy'?policy.agyEnabledAt:0;
    if(policy.revision!==p.policyRevision||policy.compaction?.revision!==p.compactionRevision||!policy.compaction.enabled
      ||!automaticMemoryOwns(policy,p.memoryId)||policy.excludedMemoryIds.includes(p.memoryId)
      ||agentEnabledAt===undefined)return false;
    const boundary=automaticMemoryObservationBoundary(db,policy.revision);
    const row=db.query(`SELECT source.payload FROM save_sources AS source
      JOIN save_jobs AS job ON job.saveId=source.saveId AND job.memoryId=source.memoryId
      JOIN save_auto_attempts AS attempt ON attempt.saveId=job.saveId AND attempt.memoryId=job.memoryId
      WHERE source.sourceKey=? AND source.sequence>? AND job.phase='local-saved' AND attempt.policyRevision=?
      AND length(source.payload)<=4096`)
      .get(p.sourceKey,boundary.afterSequence,p.policyRevision) as {payload:string}|null;
    if(!row)return false;
    const s=canonicalSaveSource(JSON.parse(row.payload));
    if(s.agent!==agent||s.coverageKind!=='complete-turn'||s.memoryId!==p.memoryId||s.sessionId!==p.providerSessionId
      ||s.completedAt<=boundary.enabledAt||memorySaveSourceKey(s)!==p.sourceKey
      ||p.requestId!=='auto_compact_'+saveDigest([['external-'+agent,s.sessionId],s.sourceDigest,s.endByte]).slice(0,40))return false;
    if(s.completedAt<=agentEnabledAt||!verify(s))return false;
    return !db.query(`SELECT 1 FROM save_sources AS source WHERE agent=? AND instanceId=? AND sessionId=?
      AND memoryId=? AND policyEpoch=? AND sequence>? AND NOT EXISTS
      (SELECT 1 FROM save_jobs AS job WHERE job.saveId=source.saveId AND job.phase='local-saved') LIMIT 1`)
      .get(agent,s.instanceId,s.sessionId,s.memoryId,s.policyEpoch,boundary.afterSequence);
  })();}catch{return false;}
}

function savedReceiptAllows(db:Database,p:Request,agent:ExternalAgent,cwd?:string):boolean {
  return externalSavedReceiptAllows(db,p,agent,source=>source.endByte===p.size
    ||agent==='claude'&&!!cwd&&claudeSavedTail({path:p.path,source},p,cwd));
}

export function externalCodexReceiptAllows(db:Database,p:Request):boolean{
  return savedReceiptAllows(db,p,'codex');
}

export function withPrivateSaveStore(appDataRoot:string,read:(store:Database)=>boolean):boolean {
  try{
    const path=join(appDataRoot,'memory-save-v2.sqlite'),stat=lstatSync(path);
    if(!stat.isFile()||stat.uid!==process.getuid?.()||stat.nlink!==1||(stat.mode&0o077)!==0)return false;
    const db=new Database(path,constants.SQLITE_OPEN_READONLY|constants.SQLITE_OPEN_NOFOLLOW);
    try{return read(db);}finally{db.close();}
  }catch{return false;}
}

/** Decide whether to observe the terminal at launch. The receipt still authorizes each write. */
export function externalSavedCompactionEnabled(appDataRoot:string,agent:'claude'|'hermes'|'agy'='claude',
  resolveAgyTarget?:()=>string|null):boolean {
  return withPrivateSaveStore(appDataRoot,db=>{
    const policy=readAutomaticMemoryPolicy(db);
    if(!policy.enabled||!policy.compaction?.enabled)return false;
    if(agent==='hermes')return policy.hermesEnabledAt!==undefined;
    if(agent!=='agy')return true;
    const targetId=policy.agyEnabledAt===undefined?null:resolveAgyTarget?.();
    return !!targetId&&(policy.scopeMemoryId===null||policy.scopeTargetId===targetId);
  });
}

type Listener={appDataRoot:string;childPid:number;
  /** Native input gate, including the wrapper's current PTY screen and input revision. */
  send:(providerSessionId:string,writeAllowed:()=>boolean)=>Promise<Result>;
};
export function startExternalCodexCompactionListener(input:Listener&{codexHome:string}):(()=>void)|null{
  return startListener({...input,agent:'codex',nativeRoot:join(input.codexHome,'sessions')});
}
export function startExternalClaudeCompactionListener(input:Listener&{configDir:string;cwd:string;launcherId:string}):(()=>void)|null{
  return startListener({...input,agent:'claude',nativeRoot:join(input.configDir,'projects')});
}
function startListener(input:Listener&{agent:ExternalAgent;nativeRoot:string;launcherId?:string;cwd?:string}):(()=>void)|null {
  const {agent}=input;
  const parent=directory(input.appDataRoot,agent,true);
  if(!parent)return null;
  let sessions:string|null=null;
  try{sessions=realpathSync(input.nativeRoot)+'/';}catch{/* The CLI can create its transcript directory after launch. */}
  const socket=socketPath(parent,process.pid);
  if(Buffer.byteLength(socket)>=104)return null;
  try{lstatSync(socket);return null;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return null;}
  const offers=new Map<string,Result>();
  let pending=false,uncertain=false;
  const readReceipt=(p:Request)=>withPrivateSaveStore(input.appDataRoot,db=>savedReceiptAllows(db,p,agent,input.cwd));
  try{
    const server=Bun.serve({unix:socket,maxRequestBodySize:4096,async fetch(http){
      if(http.method!=='POST'||new URL(http.url).pathname!==stanza)return new Response(null,{status:404});
      const p=requestOf(await http.json().catch(()=>null),agent);
      if(!p)return new Response(null,{status:400});
      const reply=(state:Result)=>Response.json({requestId:p.requestId,state});
      const timely=()=>{const left=p.expiresAt-Date.now();return left>=0&&left<=ttl(agent);};
      if(!timely()||p.launcherId!==input.launcherId)return reply('rejected');
      const previous=offers.get(p.sourceKey);
      if(previous)return reply(previous);
      if(pending||uncertain)return reply('rejected');
      pending=true;
      try{
        // Resolve again if the CLI created its sessions directory after launch.
        sessions??=realpathSync(input.nativeRoot)+'/';
        if(!p.path.startsWith(sessions)||!currentFile(p)||!readReceipt(p))return reply('rejected');
        if(agent==='codex'){
          const writer=await foregroundWriter(p.path);
          if(writer?.pid!==input.childPid||writer.ppid!==process.pid)return reply('rejected');
        }else if(await foregroundParent(input.childPid)!==process.pid)return reply('rejected');
        let state:Result='unknown';
        try{state=await input.send(p.providerSessionId,()=>timely()&&currentFile(p)&&readReceipt(p));}catch{/* The native input result is uncertain. */}
        if(state!=='rejected'){
          offers.set(p.sourceKey,state);
          while(offers.size>32)offers.delete(offers.keys().next().value!);
          if(state==='unknown')uncertain=true;
        }
        return reply(state);
      }catch{return reply('rejected');}
      finally{pending=false;}
    }});
    return ()=>{void server.stop(true);};
  }catch{return null;}
}

type ExternalBinding=ExternalCodexCompactionBinding|ExternalClaudeCompactionBinding;
class ExternalSavedCompactions<B extends ExternalBinding> {
  private readonly attempts=new Map<string,{requestId:string;outcome:AutomaticCompactionOutcome;read:SavedCompactionProof<B>['readResult']}>();
  constructor(private readonly appDataRoot:string){}

  async compact(proof:SavedCompactionProof<B>,policy:{memoryId:string;policyRevision:number;compactionRevision:number}):Promise<Result>{
    const {binding,requestId,stillCurrent}=proof,{agent}=binding;
    const transcript=binding.agent==='codex'?binding.rollout:binding.transcript;
    const parent=directory(this.appDataRoot,agent);
    if(!parent||!stillCurrent())return 'rejected';
    const pid=binding.agent==='codex'?(await foregroundWriter(transcript.path))?.ppid:binding.launcher.pid;
    if(!pid||!stillCurrent())return 'rejected';
    const socket=socketPath(parent,pid);
    try{
      const info=lstatSync(socket);
      if(!info.isSocket()||info.uid!==process.getuid?.())return 'rejected';
    }catch{return 'rejected';}
    const previous=this.outcome(binding.providerSessionId);
    if(previous&&(previous.state!=='completed'||this.attempts.get(binding.providerSessionId)?.requestId===requestId))return 'rejected';
    const sentAt=Date.now();
    const {path,dev,ino,size,mtimeMs,ctimeMs}=transcript;
    const request:Request={...policy,requestId,sourceKey:binding.sourceKey,providerSessionId:binding.providerSessionId,
      expiresAt:sentAt+ttl(agent),path,dev,ino,size,mtimeMs,ctimeMs,...(binding.agent==='claude'?{launcherId:binding.launcher.id}:{})};
    const attempt={requestId,outcome:{state:'waiting',sentAt} as AutomaticCompactionOutcome,read:proof.readResult};
    this.attempts.delete(binding.providerSessionId);
    this.attempts.set(binding.providerSessionId,attempt);
    while(this.attempts.size>16)this.attempts.delete(this.attempts.keys().next().value!);
    let state:Result='unknown';
    try{
      const response=await fetch('http://localhost'+stanza,{
        unix:socket,method:'POST',body:JSON.stringify(request),signal:AbortSignal.timeout(ttl(agent)),redirect:'error',
      });
      const receipt=response.ok?await response.json() as {requestId?:unknown;state?:unknown}:null;
      if(receipt?.requestId===requestId&&(receipt.state==='rejected'||receipt.state==='written'))state=receipt.state;
    }catch{/* A lost receipt does not authorize a second write. */}
    if(state==='rejected'&&this.attempts.get(binding.providerSessionId)===attempt)this.attempts.delete(binding.providerSessionId);
    return state;
  }

  outcome(providerSessionId:string):AutomaticCompactionOutcome|undefined{
    const attempt=this.attempts.get(providerSessionId);
    if(!attempt)return;
    const elapsed=Date.now()-attempt.outcome.sentAt;
    if(elapsed>10*60_000){this.attempts.delete(providerSessionId);return;}
    if(attempt.outcome.state==='waiting'){
      const {sentAt}=attempt.outcome,record=attempt.read(sentAt);
      if(record)attempt.outcome={state:'completed',sentAt,record};
      else if(elapsed>=5*60_000)attempt.outcome={state:'unconfirmed',sentAt};
    }
    return attempt.outcome;
  }
}

export class ExternalCodexCompactions extends ExternalSavedCompactions<ExternalCodexCompactionBinding>{}
export class ExternalClaudeCompactions extends ExternalSavedCompactions<ExternalClaudeCompactionBinding>{}
