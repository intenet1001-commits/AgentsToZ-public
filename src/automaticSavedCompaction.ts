import {lstatSync,readSync,realpathSync,type Stats} from 'node:fs';
import type {ContextCommandBinding} from './contextSessionCommand';
import type {CodexCompletedRollout} from './aiTerminalActivityTranscript';
import {parseCodexRolloutMetaHead} from './aiTerminalResume';
import {summarizeCodexRolloutLines} from './codexRolloutSummary';
import type {MemoryInputSource} from './memorySaveInputMaterializer';
import {memorySaveSourceKey,saveDigest,saveToken} from './memorySaveContract';
import {claudeCompactionFromRow,CLAUDE_COMPACTION_MARKER,codexCompactionResult,type ClaudeCompaction} from './contextCommandEvidence';
import {withLocalRegularFile} from './localMetadataFile';

export type AutomaticCompactionBinding=ContextCommandBinding&({agent:'claude'}|{agent:'codex';rollout:CodexCompletedRollout});
export type HermesCompactionBinding=ContextCommandBinding&{agent:'hermes';sourceDigest:string;turnId:string;capturedAt:number};
export type AgyCompactionBinding=ContextCommandBinding&{agent:'agy';sourceDigest:string;turnId:string;capturedAt:number;transcriptDirDigest:string};
export type TurnCompactionBinding=HermesCompactionBinding|AgyCompactionBinding;
export type OrcaSavedCompactionBinding={agent:'claude';surface:'orca';targetId:string;providerSessionId:string;paneKey:string;worktreeId:string};
export type ExternalCodexCompactionBinding={agent:'codex';surface:'external-codex';targetId:string;providerSessionId:string;
  rollout:CodexCompletedRollout;sourceKey:string};
export type ExternalClaudeCompactionBinding={agent:'claude';surface:'external-claude';targetId:string;providerSessionId:string;
  launcher:{id:string;pid:number};transcript:SavedFileStamp&{path:string};sourceKey:string};
type PostSaveBinding=AutomaticCompactionBinding|OrcaSavedCompactionBinding|ExternalCodexCompactionBinding|ExternalClaudeCompactionBinding;
export type SavedCompactionProof<B extends PostSaveBinding|TurnCompactionBinding=AutomaticCompactionBinding|TurnCompactionBinding>={binding:B;requestId:string;startedAt:number;stillCurrent:()=>boolean;
  readResult:(sentAt:number)=>ClaudeCompaction|null};
export type ClaudePressureSnapshot={cwd?:unknown;capturedAt?:unknown;launchContext?:{
  agentstozWorkroomSessionId?:unknown;orcaWorktreeId?:unknown;orcaPaneKey?:unknown;agentstozExternalClaude?:{id?:unknown;pid?:unknown}};contextWindow?:{used_percentage?:unknown}};
export function uniqueSavedCompactionBindings<B extends PostSaveBinding|TurnCompactionBinding>(bindings:readonly B[],sources:readonly MemoryInputSource[],targetId:string):B[]{
  const eligible=new Set(sources.filter(item=>item.source.coverageKind==='complete-turn')
    .map(item=>JSON.stringify([item.source.agent,item.source.sessionId])));
  const conversations=new Map<string,B|null>();
  for(const binding of bindings){
    const key=JSON.stringify([binding.agent,binding.providerSessionId]);
    if(binding.targetId===targetId&&eligible.has(key))conversations.set(key,conversations.has(key)?null:binding);
  }
  return [...conversations.values()].filter((binding):binding is B=>binding!==null);
}
export const isOrcaSavedCompactionBinding=(binding:PostSaveBinding):binding is OrcaSavedCompactionBinding=>'surface' in binding&&binding.surface==='orca';
export const isExternalCodexCompactionBinding=(binding:PostSaveBinding):binding is ExternalCodexCompactionBinding=>
  'surface' in binding&&binding.surface==='external-codex';

export function externalCodexCompactionBindings(sources:readonly MemoryInputSource[],targetId:string,cwd:string,owned:ReadonlySet<string>):ExternalCodexCompactionBinding[]{
  const latest=new Map<string,MemoryInputSource>();
  for(const item of sources){
    const source=item.source;
    if(source.agent!=='codex'||source.coverageKind!=='complete-turn'||item.binding.cwd!==cwd||owned.has(source.sessionId))continue;
    if((latest.get(source.sessionId)?.source.endByte??0)<source.endByte)latest.set(source.sessionId,item);
  }
  const rows:ExternalCodexCompactionBinding[]=[];
  for(const {path,source} of latest.values())try{
    const stamp=lstatSync(path);
    if(!stamp.isFile()||stamp.nlink!==1||stamp.size!==source.endByte)continue;
    const {dev,ino,size,mtimeMs,ctimeMs}=stamp;
    rows.push({agent:'codex',surface:'external-codex',targetId,providerSessionId:source.sessionId,
      rollout:{path,dev,ino,size,mtimeMs,ctimeMs,key:`codex:${source.turnId}`},sourceKey:memorySaveSourceKey(source)});
  }catch{/* Unreadable or rotated transcripts cannot authorize input. */}
  return rows;
}

export const isExternalClaudeCompactionBinding=(binding:PostSaveBinding):binding is ExternalClaudeCompactionBinding=>
  'surface' in binding&&binding.surface==='external-claude';

function externalClaudeLauncher(snapshot:ClaudePressureSnapshot|null):ExternalClaudeCompactionBinding['launcher']|null{
  const context=snapshot?.launchContext;
  if(!context||context.agentstozWorkroomSessionId||context.orcaPaneKey||context.orcaWorktreeId)return null;
  const {id,pid}=context.agentstozExternalClaude??{};
  return typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
    &&typeof pid==='number'&&Number.isSafeInteger(pid)&&pid>1&&pid<=2147483647?{id,pid}:null;
}

export function externalClaudeCompactionBindings(sources:readonly MemoryInputSource[],targetId:string,cwd:string,
  snapshot:(sessionId:string)=>ClaudePressureSnapshot|null):ExternalClaudeCompactionBinding[]{
  const latest=new Map<string,MemoryInputSource>();
  for(const item of sources){
    const source=item.source;
    if(source.agent!=='claude'||source.coverageKind!=='complete-turn'||item.binding.cwd!==cwd)continue;
    if((latest.get(source.sessionId)?.source.endByte??0)<source.endByte)latest.set(source.sessionId,item);
  }
  const rows:ExternalClaudeCompactionBinding[]=[];
  for(const {path,source} of latest.values())try{
    const reading=snapshot(source.sessionId),launcher=externalClaudeLauncher(reading);
    if(!launcher||reading?.cwd!==cwd)continue;
    const stamp=lstatSync(path);
    if(!stamp.isFile()||stamp.nlink!==1||stamp.size<source.endByte)continue;
    const {dev,ino,size,mtimeMs,ctimeMs}=stamp;
    rows.push({agent:'claude',surface:'external-claude',targetId,providerSessionId:source.sessionId,launcher,
      transcript:{path,dev,ino,size,mtimeMs,ctimeMs},sourceKey:memorySaveSourceKey(source)});
  }catch{/* Unreadable native transcripts do not identify a conversation. */}
  return rows;
}

export function orcaSavedCompactionBindings(sources:readonly MemoryInputSource[],targetId:string,cwd:string,
  snapshot:(sessionId:string)=>ClaudePressureSnapshot|null):OrcaSavedCompactionBinding[]{
  const sessions=new Set(sources.filter(item=>item.source.agent==='claude'&&item.binding.cwd===cwd).map(item=>item.source.sessionId));
  return [...sessions].flatMap(providerSessionId=>{
    const reading=snapshot(providerSessionId),context=reading?.launchContext;
    const paneKey=context?.orcaPaneKey,worktreeId=context?.orcaWorktreeId;
    return reading?.cwd===cwd&&!context?.agentstozWorkroomSessionId&&typeof paneKey==='string'&&paneKey
      &&typeof worktreeId==='string'&&worktreeId
      ?[{agent:'claude',surface:'orca',targetId,providerSessionId,paneKey,worktreeId}]:[];
  });
}

// Claude writes the boundary before the summary. Read the beginning of the append,
// even if a long summary has already pushed the boundary out of the transcript tail.
const MAX_COMPACTION_APPEND=512*1024;
function readExact(fd:number,start:number,length:number):Buffer|null{
  const bytes=Buffer.alloc(length);
  let offset=0;
  while(offset<length){
    const count=readSync(fd,bytes,offset,length-offset,start+offset);
    if(count<=0)return null;
    offset+=count;
  }
  return bytes;
}
const matchesInode=(a:{dev:number;ino:number},b:{dev:number;ino:number})=>a.dev===b.dev&&a.ino===b.ino;
type SavedFileStamp=Pick<Stats,'dev'|'ino'|'size'|'mtimeMs'|'ctimeMs'>;
const sameSavedFile=(a:SavedFileStamp,b:SavedFileStamp)=>matchesInode(a,b)&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;

const claudeIdleMetadata=new Set(['last-prompt','ai-title','mode','permission-mode','session-owner','atis-latch','data-flow-records']);
/** Native Claude appends Stop hooks and status metadata after the final answer.
 * Only the same owned chain of known idle records can trail saved coverage. */
export function claudeSavedTail(item:Pick<MemoryInputSource,'path'|'source'>,stat:SavedFileStamp,cwd:string):boolean{
  const end=item.source.endByte,sessionId=item.source.sessionId;
  if(stat.size<=end||stat.size-end>MAX_COMPACTION_APPEND)return false;
  return withLocalRegularFile(item.path,(fd,info)=>{
    if(!sameSavedFile(stat,info))return false;
    const start=Math.max(item.source.startByte,end-64*1024);
    const last=readExact(fd,start,end-start),tail=readExact(fd,end,info.size-end);
    if(last?.at(-1)!==10||tail?.at(-1)!==10)return false;
    const line=last.lastIndexOf(10,last.length-2)+1;
    if(!line&&start!==item.source.startByte)return false;
    const decode=(bytes:Buffer)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    const answer=JSON.parse(decode(last.subarray(line)));
    if(answer.type!=='assistant'||answer.sessionId!==sessionId||answer.cwd!==cwd||answer.isSidechain===true
      ||answer.message?.stop_reason!=='end_turn'||!saveToken(answer.uuid))return false;
    let parent=answer.uuid;
    for(const entry of decode(tail.subarray(0,-1)).split('\n')){
      const row=JSON.parse(entry);
      // Claude owns transcript rows through sessionId. Its separate wire
      // session_id can remain the original API session after a native /clear.
      if(row?.sessionId!==sessionId||(row.cwd!==undefined&&row.cwd!==cwd)||row.isSidechain===true)return false;
      if(claudeIdleMetadata.has(row.type)&&row.uuid===undefined
        &&(row.type!=='last-prompt'||row.leafUuid===parent))continue;
      if(row.type==='cost-state'&&row.uuid===undefined&&Number.isFinite(row.totalCostUSD)
        &&typeof row.hasUnknownModelCost==='boolean')continue;
      const stopAttachment=row.type==='attachment'&&(row.attachment?.type==='prompt_snapshot'
        ||row.attachment?.type==='hook_success'&&row.attachment.hookEvent==='Stop');
      const stopSystem=row.type==='system'&&(row.subtype==='turn_duration'
        ||row.subtype==='stop_hook_summary'&&row.preventedContinuation===false);
      if((!stopAttachment&&!stopSystem)||row.cwd!==cwd||row.parentUuid!==parent||!saveToken(row.uuid))return false;
      parent=row.uuid;
    }
    return sameSavedFile(stat,lstatSync(item.path));
  })===true;
}

function codexSavedPressure(binding:Extract<PostSaveBinding,{agent:'codex'}>,path:string,stat:Stats,cwd:string,turnStart:number):number|null{
  if(binding.rollout.path!==path||!sameSavedFile(binding.rollout,stat))return null;
  return withLocalRegularFile(path,(fd,info)=>{
    if(!sameSavedFile(stat,info))return null;
    const head=readExact(fd,0,Math.min(info.size,256*1024));
    const meta=head&&parseCodexRolloutMetaHead(head.toString('utf8'));
    if(!meta?.interactiveCli||meta.id!==binding.providerSessionId||realpathSync(meta.cwd)!==cwd)return null;
    const start=Math.max(turnStart,info.size-MAX_COMPACTION_APPEND);
    const tail=readExact(fd,start,info.size-start);
    if(!tail||tail.at(-1)!==10)return null;
    const summary=summarizeCodexRolloutLines(tail.subarray(start>turnStart?tail.indexOf(10)+1:0).toString('utf8').split('\n'));
    const usage=summary.latestContextUsage,end=summary.lifecycle;
    return end?.state==='complete'&&usage&&usage.usedPercent>=80?Date.parse(usage.capturedAt):null;
  });
}

/** A local save can cover earlier turns or fragments. The last selected
 * complete turn must still reach the end of the exact owned transcript. */
export function prepareSavedCompaction<B extends PostSaveBinding>(input:{
  sources:readonly MemoryInputSource[];
  bindings:readonly B[];
  targetId:string;
  cwd:string;
  enabled:()=>boolean;
  snapshot:(sessionId:string)=>ClaudePressureSnapshot|null;
  now?:()=>number;
}):SavedCompactionProof<B>|null {
  if(!input.enabled())return null;
  const now=input.now??Date.now;
  const sourceMatches=(binding:B,item:MemoryInputSource)=>item.source.agent===binding.agent
    &&item.source.coverageKind==='complete-turn'&&item.source.sessionId===binding.providerSessionId;
  const matches=input.bindings.filter(binding=>binding.targetId===input.targetId&&input.sources.some(item=>sourceMatches(binding,item)));
  if(matches.length!==1)return null;
  const binding=matches[0]!;
  const item=input.sources.filter(item=>sourceMatches(binding,item)).reduce((last,item)=>item.source.endByte>last.source.endByte?item:last);
  const fresh=(capturedAt:number)=>{
    const age=now()-capturedAt;
    return age>=0&&age<=5*60_000;
  };
  let codexCapturedAt:number|null=null;
  const pressure=()=>{
    if(binding.agent==='codex')return codexCapturedAt!==null&&fresh(codexCapturedAt);
    const reading=input.snapshot(binding.providerSessionId);
    const capturedAt=typeof reading?.capturedAt==='string'?Date.parse(reading.capturedAt):NaN;
    const used=reading?.contextWindow?.used_percentage;
    const context=reading?.launchContext;
    const launcher=isExternalClaudeCompactionBinding(binding)?externalClaudeLauncher(reading):null;
    const matchesSurface=isExternalClaudeCompactionBinding(binding)
      ?launcher?.id===binding.launcher.id&&launcher.pid===binding.launcher.pid
      :isOrcaSavedCompactionBinding(binding)
        ?!context?.agentstozWorkroomSessionId&&context?.orcaPaneKey===binding.paneKey&&context?.orcaWorktreeId===binding.worktreeId
        :context?.agentstozWorkroomSessionId===binding.sessionId;
    return matchesSurface&&reading?.cwd===input.cwd
      &&fresh(capturedAt)&&typeof used==='number'&&used>=80&&used<=100;
  };
  try{
    if(item.binding.cwd!==input.cwd||realpathSync(item.path)!==item.path)return null;
    const before=lstatSync(item.path);
    if(!before.isFile()||before.nlink!==1||before.size<item.source.endByte)return null;
    if(before.size!==item.source.endByte&&(binding.agent!=='claude'||!claudeSavedTail(item,before,input.cwd)))return null;
    if(binding.agent==='codex'){
      if(binding.rollout.key!==`codex:${item.source.turnId}`)return null;
      codexCapturedAt=codexSavedPressure(binding,item.path,before,input.cwd,item.source.startByte);
    }
    if(isExternalClaudeCompactionBinding(binding)&&(binding.transcript.path!==item.path||!sameSavedFile(binding.transcript,before)
      ||binding.sourceKey!==memorySaveSourceKey(item.source)))return null;
    if(!pressure())return null;
    let lastReadSize=before.size;
    const origin=isOrcaSavedCompactionBinding(binding)?['orca',binding.worktreeId,binding.paneKey,binding.providerSessionId]
      :isExternalCodexCompactionBinding(binding)?['external-codex',binding.providerSessionId]
      :isExternalClaudeCompactionBinding(binding)?['external-claude',binding.providerSessionId]:binding.sessionId;
    return {binding,startedAt:now(),requestId:'auto_compact_'+saveDigest([origin,item.source.sourceDigest,item.source.endByte]).slice(0,40),
      readResult:sentAt=>withLocalRegularFile(item.path,(fd,info)=>{
        if(!matchesInode(info,before)||info.nlink!==1||info.size<=lastReadSize)return null;
        // Codex's replacement history can be large; its typed completion follows that record.
        const start=binding.agent==='codex'?Math.max(before.size,info.size-MAX_COMPACTION_APPEND):before.size;
        const bytes=readExact(fd,start,Math.min(info.size-start,MAX_COMPACTION_APPEND));
        if(!bytes)return null;
        if(binding.agent==='codex'){
          lastReadSize=info.size;
          const end=bytes.lastIndexOf(10);
          return end<0?null:codexCompactionResult(bytes.toString('utf8',start>before.size?bytes.indexOf(10)+1:0,end+1),binding.providerSessionId,sentAt,now());
        }
        lastReadSize=info.size-before.size>=MAX_COMPACTION_APPEND?Infinity:info.size;
        for(let at=bytes.indexOf(CLAUDE_COMPACTION_MARKER);at>=0;at=bytes.indexOf(CLAUDE_COMPACTION_MARKER,at+CLAUDE_COMPACTION_MARKER.length)){
          const end=bytes.indexOf(0x0a,at);
          if(end<0)break; // The CLI may still be appending this row.
          const start=bytes.lastIndexOf(0x0a,at)+1;
          if(end-start>16*1024)continue;
          const row=claudeCompactionFromRow(bytes.toString('utf8',start,end),binding.providerSessionId);
          const completedAt=row?Date.parse(row.at):NaN;
          if(row?.trigger==='manual'&&completedAt>=sentAt&&completedAt<=now()&&completedAt-sentAt<=5*60_000)return row;
        }
        return null;
      }),
      stillCurrent:()=>{
        try{
          if(!input.enabled()||!pressure()||realpathSync(item.path)!==item.path)return false;
          const current=lstatSync(item.path);
          return current.isFile()&&current.nlink===1&&sameSavedFile(current,before);
        }catch{return false;}
      }};
  }catch{return null;}
}
