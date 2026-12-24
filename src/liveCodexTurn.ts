import {readSync} from 'node:fs';
import {withLocalRegularFile} from './localMetadataFile';
import {DESKTOP_EFFORT_LEVELS} from './computerUseEffortProtocol';
import {watchLiveReceiptFile,type LiveDesktopTurn} from './liveDesktopComposer';

const WAITING={accepted:false,completed:false,output:''};
const UNAVAILABLE={...WAITING,unavailable:true as const};
const LIMIT=512*1024;
interface Event {type:string;payload?:{id?:string;originator?:string;model_provider?:string;cwd?:string;type?:string;turn_id?:string;message?:string;last_agent_message?:string}}
type ClaudeContent=string|{type?:string;text?:string}[];
interface ClaudeRow {type:string;sessionId?:string;cwd?:string;uuid?:string;parentUuid?:string;isSidechain?:boolean;
 perTurnEffort?:string;effort?:string;message?:{content?:ClaudeContent;stop_reason?:string;model?:string}};
function readString(fd:number,start:number,size:number){
 const bytes=Buffer.alloc(size);
 let offset=0;
 while(offset<size){const n=readSync(fd,bytes,offset,size-offset,start+offset);if(!n)return null;offset+=n;}
 return bytes.toString('utf8');
}
function rows(text:string){
 const lines=text.split('\n');lines.pop();
 return lines.flatMap(line=>{try{return [JSON.parse(line) as Event];}catch{return [];}});
}
/** Anchors both readbacks to the original desktop rollout inode, after the last complete prior record. */
export function bindLiveCodexTurn(path:string,sessionId:string,cwd:string,text:string):LiveDesktopTurn|null{
 const baseline=withLocalRegularFile(path,(fd,stat)=>{
  const meta=rows(readString(fd,0,Math.min(stat.size,65536))??'')[0];
  if(meta?.type!=='session_meta'||meta.payload?.id!==sessionId||meta.payload.cwd!==cwd
   ||meta.payload.originator!=='Codex Desktop'||meta.payload.model_provider!=='openai')return null;
  const start=Math.max(0,stat.size-LIMIT),tail=readString(fd,start,stat.size-start);
  if(!tail?.endsWith('\n'))return null;
  const last=rows(tail).findLast(r=>r.type==='event_msg'&&['task_started','task_complete','turn_aborted'].includes(r.payload?.type??''));
  if(last?.payload?.type==='task_started')return null;
  return {dev:stat.dev,ino:stat.ino,offset:stat.size,modified:stat.mtimeMs,changed:stat.ctimeMs};
 });
 if(!baseline)return null;
 let armed=false;
 let cached:{size:number;modified:number;changed:number;result:ReturnType<LiveDesktopTurn['read']>}|undefined;
 return {
  beginSubmission:()=>{
   const unchanged=withLocalRegularFile(path,(_fd,stat)=>stat.dev===baseline.dev&&stat.ino===baseline.ino&&stat.size===baseline.offset
    &&stat.mtimeMs===baseline.modified&&stat.ctimeMs===baseline.changed);
   if(armed||unchanged!==true)throw Error('보내기 전에 Codex 대화 기록이 변경되었습니다.');
   armed=true;
  },
  watchReceipt:changed=>watchLiveReceiptFile(path,changed),
  read:()=>armed?(withLocalRegularFile(path,(fd,stat)=>{
   if(stat.dev!==baseline.dev||stat.ino!==baseline.ino||stat.size<baseline.offset||stat.size-baseline.offset>LIMIT)return UNAVAILABLE;
   if(cached&&cached.size===stat.size&&cached.modified===stat.mtimeMs&&cached.changed===stat.ctimeMs)return cached.result;
   const appended=readString(fd,baseline.offset,stat.size-baseline.offset);
   if(appended===null)return UNAVAILABLE;
   const result=codexTurnResult(rows(appended),text);
   cached={size:stat.size,modified:stat.mtimeMs,changed:stat.ctimeMs,result};
   return result;
  })??UNAVAILABLE):WAITING,
 };
}

function codexTurnResult(rows:Event[],text:string):ReturnType<LiveDesktopTurn['read']>{
 const events=rows.filter(row=>row.type==='event_msg');
 const user=events.findIndex(row=>row.payload?.type==='user_message');
 if(user<0)return WAITING;
 if(events[user]?.payload?.message!==text)return UNAVAILABLE;
 const before=events.slice(0,user).findLast(row=>row.payload?.type==='task_started');
 const after=events.slice(user+1),laterBoundary=after.findIndex(row=>row.payload?.type==='user_message');
 const sameRequest=laterBoundary<0?after:after.slice(0,laterBoundary);
 const turnId=before?.payload?.turn_id??sameRequest.find(row=>row.payload?.type==='task_started')?.payload?.turn_id;
 if(!turnId)return laterBoundary<0?WAITING:UNAVAILABLE;
 const end=sameRequest.find(row=>row.payload?.turn_id===turnId&&['task_complete','turn_aborted'].includes(row.payload?.type??''));
 if(end?.payload?.type==='turn_aborted')return {accepted:true,completed:false,output:'',unavailable:true};
 if(end?.payload?.type==='task_complete')return {accepted:true,completed:true,output:(end.payload.last_agent_message??'').slice(0,4000)};
 return {accepted:true,completed:false,output:'',...(laterBoundary>=0?{unavailable:true as const}:{})};
}

export function claudeLiveInvocationConfiguration(model:unknown,effort:unknown):ReturnType<LiveDesktopTurn['read']>['configurationRuntime'] {
 if(typeof model!=='string'||!/^claude-[a-z0-9._-]{1,100}$/i.test(model))return undefined;
 const confirmedEffort=DESKTOP_EFFORT_LEVELS.find(level=>level===effort);
 return {model,...(confirmedEffort?{effort:confirmedEffort}:{})};
}

const participantText=(content:ClaudeContent|undefined)=>
 typeof content==='string'?content:Array.isArray(content)?content.filter(c=>c?.type==='text'&&typeof c.text==='string').map(c=>c.text).join(''):'';

/** Orca input uses its terminal receipt. Results come from the same Claude session, following the new user's chain. */
export function bindLiveClaudeTurn(path:string,sessionId:string,cwd:string,text:string):
 (LiveDesktopTurn&{beginSubmission():void})|null{
 const baseline=withLocalRegularFile(path,(fd,stat)=>{
  const head=rows(readString(fd,0,Math.min(stat.size,65536))??'') as ClaudeRow[];
  if(!head.some(row=>row.sessionId===sessionId&&row.cwd===cwd&&row.isSidechain!==true&&(row.type==='user'||row.type==='assistant'))
     ||stat.size===0||readString(fd,stat.size-1,1)!=='\n')return null;
  return {dev:stat.dev,ino:stat.ino,offset:stat.size,modified:stat.mtimeMs,changed:stat.ctimeMs};
 });
 if(!baseline)return null;
 let armed=false;
 let cachedSize=-1,cached=WAITING as ReturnType<LiveDesktopTurn['read']>;
 return {beginSubmission:()=>{
  const unchanged=withLocalRegularFile(path,(_fd,stat)=>stat.dev===baseline.dev&&stat.ino===baseline.ino&&stat.size===baseline.offset
   &&stat.mtimeMs===baseline.modified&&stat.ctimeMs===baseline.changed);
  if(armed||unchanged!==true)throw Error('보내기 전에 Orca Claude Code 대화 기록이 변경되었습니다.');
  armed=true;
 },watchReceipt:changed=>watchLiveReceiptFile(path,changed),read:()=>armed?(withLocalRegularFile(path,(fd,stat)=>{
  if(stat.dev!==baseline.dev||stat.ino!==baseline.ino||stat.size<baseline.offset||stat.size-baseline.offset>LIMIT)return UNAVAILABLE;
  if(cachedSize===stat.size)return cached;
  cachedSize=stat.size;
  const events=(rows(readString(fd,baseline.offset,stat.size-baseline.offset)??'') as ClaudeRow[])
   .filter(row=>row.sessionId===sessionId&&row.isSidechain!==true);
  const start=events.findIndex(row=>row.type==='user'&&participantText(row.message?.content).trim().length>0);
  if(start<0)return cached=WAITING;
  const input=events[start]!;
  if(participantText(input.message?.content)!==text||!input.uuid||input.cwd!==cwd)return cached=UNAVAILABLE;
  const lineage=new Set([input.uuid]);
  let configurationRuntime:ReturnType<LiveDesktopTurn['read']>['configurationRuntime'];
  for(const row of events.slice(start+1)){
   if(row.type==='user'&&participantText(row.message?.content).trim())return cached={accepted:true,completed:false,output:'',unavailable:true};
   if(!row.uuid||!row.parentUuid||!lineage.has(row.parentUuid))continue;
   lineage.add(row.uuid);
   const result=participantText(row.message?.content);
   if(row.type!=='assistant')continue;
   if(row.cwd===cwd)configurationRuntime??=claudeLiveInvocationConfiguration(row.message?.model,row.perTurnEffort??row.effort);
   if(row.message?.stop_reason==='end_turn'&&result.trim())return cached={accepted:true,completed:true,output:result.slice(0,4000),...(configurationRuntime?{configurationRuntime}:{})};
  }
  return cached={accepted:true,completed:false,output:''};
 })??UNAVAILABLE):WAITING};
}
