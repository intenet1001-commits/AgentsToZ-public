import {lstatSync,opendirSync,readSync,realpathSync,statSync} from 'node:fs';
import {basename,isAbsolute,join} from 'node:path';
import {withLocalRegularFile,withoutDatalessMaterialization} from './localMetadataFile';
import {watchLiveReceiptFile,type LiveDesktopTurn} from './liveDesktopComposer';
import {claudeLiveInvocationConfiguration} from './liveCodexTurn';
import {claudeProjectSlugCandidates} from './sessionTranscript';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const DESKTOP_SESSION=/^local_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_DIRECTORY_ENTRIES=512,MAX_MANIFEST=1024*1024,MAX_INVENTORY_BYTES=24*1024*1024;
const TRANSCRIPT_WINDOW=512*1024;
type RecordObject=Record<string,unknown>;
const object=(v:unknown):RecordObject|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as RecordObject:null;
const uid=process.getuid?.();

export interface ClaudeDesktopLiveSession {
  /** Claude's local desktop route uses this ID; the transcript uses cliSessionId. */
  sessionId:string;
  cliSessionId:string;
  cwd:string;
  title:string;
  lastActivityAt:number;
  model:string|null;
  effort:string|null;
}
interface Manifest extends ClaudeDesktopLiveSession {
  completedTurns:number|null;
  lastAssistantUuid:string|null;
}

function readExactly(fd:number,start:number,size:number):Buffer|null {
  const data=Buffer.alloc(size);
  for(let offset=0;offset<size;){
    const count=readSync(fd,data,offset,size-offset,start+offset);
    if(!count)return null;
    offset+=count;
  }
  return data;
}

function manifestAt(path:string,budget?:{remaining:number}):Manifest|null {
  const expected=basename(path,'.json');
  return withLocalRegularFile(path,(fd,info)=>{
    if(uid!==undefined&&info.uid!==uid||info.size>MAX_MANIFEST||info.size===0)return null;
    if(budget){
      budget.remaining-=info.size;
      if(budget.remaining<0)return null;
    }
    const bytes=readExactly(fd,0,info.size);
    if(!bytes)return null;
    const row=object(JSON.parse(bytes.toString('utf8')) as unknown);
    if(!row||row.sessionId!==expected||!DESKTOP_SESSION.test(expected)||typeof row.cliSessionId!=='string'||!UUID.test(row.cliSessionId)
       ||row.isArchived!==false||typeof row.cwd!=='string'||!isAbsolute(row.cwd)||typeof row.title!=='string'
       ||typeof row.lastActivityAt!=='number'||!Number.isFinite(row.lastActivityAt)||row.lastActivityAt<=0)return null;
    const title=row.title.normalize('NFC').trim();
    if(!title||title.length>250||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title))return null;
    const cwd=realpathSync(row.cwd);
    if(!statSync(cwd).isDirectory())return null;
    const completedTurns=typeof row.completedTurns==='number'&&Number.isSafeInteger(row.completedTurns)&&row.completedTurns>=0?row.completedTurns:null;
    const lastAssistantUuid=typeof row.lastAssistantUuid==='string'&&UUID.test(row.lastAssistantUuid)?row.lastAssistantUuid:null;
    const model=typeof row.model==='string'&&/^claude-[a-z0-9._-]{1,100}$/i.test(row.model)?row.model:null;
    const effort=typeof row.effort==='string'&&/^(?:low|medium|high|xhigh|max|ultra)$/.test(row.effort)?row.effort:null;
    return {sessionId:expected,cliSessionId:row.cliSessionId,cwd,title,lastActivityAt:row.lastActivityAt,model,effort,completedTurns,lastAssistantUuid};
  });
}

function exactManifestInventory(root:string):{path:string;manifest:Manifest}[]|null {
  try{return withoutDatalessMaterialization(()=>{
    const info=lstatSync(root);
    if(!info.isDirectory()||uid!==undefined&&info.uid!==uid)return null;
    const base=realpathSync(root),budget={remaining:MAX_INVENTORY_BYTES};
    let count=0;
    const all:{path:string;manifest:Manifest}[]=[];
    const walk=(directory:string,depth:number)=>{
      if(realpathSync(directory)!==directory||!lstatSync(directory).isDirectory())throw Error('unverified directory');
      const handle=opendirSync(directory);
      try{
        for(let entry=handle.readSync();entry;entry=handle.readSync()){
          if(++count>MAX_DIRECTORY_ENTRIES)throw Error('manifest inventory limit');
          const path=join(directory,entry.name);
          if(depth<2&&entry.isDirectory()&&UUID.test(entry.name)){walk(path,depth+1);continue;}
          if(depth!==2||!entry.name.endsWith('.json')||!DESKTOP_SESSION.test(basename(entry.name,'.json')))continue;
          if(!entry.isFile())throw Error('unverified manifest');
          const manifest=manifestAt(path,budget);
          if(budget.remaining<0)throw Error('manifest byte limit');
          if(manifest)all.push({path,manifest});
        }
      }finally{handle.closeSync();}
    };
    walk(base,0);
    const desktopIds=new Map<string,number>(),cliIds=new Map<string,number>();
    for(const {manifest} of all){
      desktopIds.set(manifest.sessionId,(desktopIds.get(manifest.sessionId)??0)+1);
      cliIds.set(manifest.cliSessionId,(cliIds.get(manifest.cliSessionId)??0)+1);
    }
    return all.filter(({manifest})=>desktopIds.get(manifest.sessionId)===1&&cliIds.get(manifest.cliSessionId)===1);
  });}catch{return null;}
}

export function readClaudeDesktopLiveSessions(root:string):ClaudeDesktopLiveSession[] {
  return (exactManifestInventory(root)??[]).map(({manifest:{sessionId,cliSessionId,cwd,title,lastActivityAt,model,effort}})=>
    ({sessionId,cliSessionId,cwd,title,lastActivityAt,model,effort})).sort((a,b)=>b.lastActivityAt-a.lastActivityAt);
}

/** Claude Desktop 7.37095.0's `code/continue` handler resolves this exact local ID in the active account.
 * LaunchServices dispatch can succeed even if Claude falls back to its landing screen. The URL is not a composer witness. */
export function claudeDesktopLiveOpenUrl(session:Pick<ClaudeDesktopLiveSession,'sessionId'>):string|null {
  return DESKTOP_SESSION.test(session.sessionId)?`claude://code/continue?session=${encodeURIComponent(session.sessionId)}`:null;
}

/** Probe both supported project slugs for one exact CLI filename without losing collisions to a latest-file index. */
export function claudeDesktopLiveTranscriptPaths(projectsRoot:string,target:Pick<ClaudeDesktopLiveSession,'cwd'|'cliSessionId'>):string[]|null {
  if(!isAbsolute(projectsRoot)||!isAbsolute(target.cwd)||!UUID.test(target.cliSessionId))return null;
  try{return withoutDatalessMaterialization(()=>{
    const root=lstatSync(projectsRoot);
    if(!root.isDirectory()||uid!==undefined&&root.uid!==uid)return null;
    const canonicalRoot=realpathSync(projectsRoot);
    const paths:string[]=[];
    for(const slug of claudeProjectSlugCandidates(target.cwd)){
      const directory=join(canonicalRoot,slug),folder=lstatSync(directory,{throwIfNoEntry:false});
      if(!folder)continue;
      if(!folder.isDirectory()||uid!==undefined&&folder.uid!==uid||realpathSync(directory)!==directory)return null;
      const path=join(directory,target.cliSessionId+'.jsonl');
      const file=lstatSync(path,{throwIfNoEntry:false});
      if(!file)continue;
      if(!file.isFile()||uid!==undefined&&file.uid!==uid)return null;
      paths.push(path);
    }
    return paths;
  });}catch{return null;}
}

const WAITING={accepted:false,completed:false,output:''} as const;
const UNAVAILABLE={...WAITING,unavailable:true} as const;
const ACCEPTED={accepted:true,completed:false,output:''} as const;

function sameSession(row:RecordObject,session:ClaudeDesktopLiveSession):boolean {
  return row.sessionId===session.cliSessionId&&row.entrypoint==='claude-desktop'&&row.isSidechain===false;
}
const humanDesktop=(row:RecordObject)=>row.type==='user'&&row.turnOrigin==='human'&&row.clientPlatform==='desktop_app'&&row.isMeta!==true;
const modelDesktop=(row:RecordObject)=>row.type==='assistant'&&row.madeBy==='model';
const nativeId=(v:unknown):v is string=>typeof v==='string'&&UUID.test(v);

function extendLineage(row:RecordObject,lineage:Set<string>):row is RecordObject&{uuid:string} {
  if(!nativeId(row.uuid)||!nativeId(row.parentUuid)||!lineage.has(row.parentUuid))return false;
  lineage.add(row.uuid);
  return true;
}

/** A final text-only record may omit effort already recorded on its tool-call
 * path. A different model or conflicting effort leaves only the final model. */
function completedRuntimeConfiguration(final:RecordObject,ancestors:ReadonlyMap<string,RecordObject>,cwd:string){
  const current=claudeLiveInvocationConfiguration(object(final.message)?.model,final.perTurnEffort??final.effort);
  if(!current||current.effort)return current;
  let effort:NonNullable<ReturnType<typeof claudeLiveInvocationConfiguration>>['effort'];
  let parent=final.parentUuid;
  const visited=new Set<string>();
  while(nativeId(parent)){
    const row=ancestors.get(parent);
    if(!row)break;
    if(visited.has(parent))return current;
    visited.add(parent);
    if(modelDesktop(row)&&row.cwd===cwd){
      const observed=claudeLiveInvocationConfiguration(object(row.message)?.model,row.perTurnEffort);
      if(observed&&(observed.model!==current.model||effort&&observed.effort&&effort!==observed.effort))return current;
      effort??=observed?.effort;
    }
    parent=row.parentUuid;
  }
  return effort?{...current,effort}:current;
}

function plainText(value:unknown,allText:boolean):string|null {
  if(typeof value==='string')return value;
  if(!Array.isArray(value))return null;
  let text='';
  for(const raw of value){
    const block=object(raw);
    if(block?.type==='text'&&typeof block.text==='string')text+=block.text;
    else if(allText)return null;
  }
  return text;
}

function transcriptRows(bytes:Buffer,truncatedHead=false):RecordObject[]|null {
  const lines=bytes.toString('utf8').split('\n');
  lines.pop(); // The final line may still be written. Only complete records are evidence.
  if(truncatedHead)lines.shift();
  const rows:RecordObject[]=[];
  try{
    for(const line of lines){
      if(!line.trim())continue;
      const row=object(JSON.parse(line) as unknown);
      if(!row)return null;
      rows.push(row);
    }
  }catch{return null;}
  return rows;
}

/** The caller supplies candidate transcript paths from the host's local index. A receipt requires the exact native
 * desktop/CLI identity, original transcript inode, new desktop-human input and the app's matching terminal reply. */
export function bindClaudeDesktopLiveTurn(root:string,target:ClaudeDesktopLiveSession,transcripts:readonly string[],text:string):LiveDesktopTurn|null {
  const record=exactManifestInventory(root)?.find(({manifest})=>manifest.sessionId===target.sessionId&&manifest.cliSessionId===target.cliSessionId&&manifest.cwd===target.cwd&&manifest.title===target.title);
  const original=record?.manifest;
  if(!original||!record||original.completedTurns===null||!original.lastAssistantUuid||!text.trim())return null;
  const matches=transcripts.filter(path=>isAbsolute(path)&&basename(path,'.jsonl')===target.cliSessionId&&path.endsWith('.jsonl'));
  if(matches.length!==1)return null;
  const path=matches[0]!;
  const baseline=withLocalRegularFile(path,(fd,info)=>{
    if(uid!==undefined&&info.uid!==uid||!info.size)return null;
    const start=Math.max(0,info.size-TRANSCRIPT_WINDOW),tail=readExactly(fd,start,info.size-start);
    if(!tail||tail.at(-1)!==10)return null;
    const rows=transcriptRows(tail,start!==0)?.filter(row=>sameSession(row,target));
    if(!rows)return null;
    const index=rows.findIndex(row=>modelDesktop(row)&&row.uuid===original.lastAssistantUuid&&object(row.message)?.stop_reason==='end_turn'&&row.cwd===target.cwd);
    if(index<0||rows.slice(index+1).some(row=>humanDesktop(row)||modelDesktop(row)))return null;
    const lineage=new Set([original.lastAssistantUuid!]);
    for(const row of rows.slice(index+1))extendLineage(row,lineage);
    return {dev:info.dev,ino:info.ino,offset:info.size,modified:info.mtimeMs,changed:info.ctimeMs,lineage};
  });
  if(!baseline)return null;
  const readManifest=()=>{
    const current=manifestAt(record.path);
    return current&&current.sessionId===target.sessionId&&current.cliSessionId===target.cliSessionId
      &&current.cwd===target.cwd&&current.title===target.title&&current.completedTurns!==null?current:null;
  };
  let armed=false;
  let finished:ReturnType<LiveDesktopTurn['read']>|undefined;
  return {beginSubmission:()=>{
    const current=readManifest();
    const unchanged=withLocalRegularFile(path,(_fd,info)=>info.dev===baseline.dev&&info.ino===baseline.ino&&info.size===baseline.offset
      &&info.mtimeMs===baseline.modified&&info.ctimeMs===baseline.changed);
    if(armed||!current||current.completedTurns!==original.completedTurns||current.lastAssistantUuid!==original.lastAssistantUuid||unchanged!==true)
      throw Error('보내기 전에 Claude 대화 기록이 변경되었습니다.');
    armed=true;
  },watchReceipt:changed=>watchLiveReceiptFile(path,changed),read:()=>{
    if(!armed)return WAITING;
    if(finished)return finished;
    const current=readManifest();
    if(!current)return finished=UNAVAILABLE;
    const observed=withLocalRegularFile<ReturnType<LiveDesktopTurn['read']>>(path,(fd,info)=>{
      if(info.dev!==baseline.dev||info.ino!==baseline.ino||info.size<baseline.offset||info.size-baseline.offset>TRANSCRIPT_WINDOW)return UNAVAILABLE;
      const delta=readExactly(fd,baseline.offset,info.size-baseline.offset);
      const rows=delta?transcriptRows(delta)?.filter(row=>sameSession(row,target)):null;
      if(!rows)return UNAVAILABLE;
      const at=rows.findIndex(humanDesktop);
      if(at<0)return current.completedTurns!==original.completedTurns?UNAVAILABLE:WAITING;
      const user=rows[at]!;
      const priorLineage=new Set(baseline.lineage);
      for(const row of rows.slice(0,at))extendLineage(row,priorLineage);
      if(user.cwd!==target.cwd||!extendLineage(user,priorLineage)||plainText(object(user.message)?.content,true)!==text)return UNAVAILABLE;
      const lineage=new Set([user.uuid]);
      const ancestors=new Map<string,RecordObject>();
      for(const row of rows.slice(at+1)){
        if(humanDesktop(row))return {...ACCEPTED,unavailable:true};
        if(!extendLineage(row,lineage))continue;
        const message=object(row.message);
        if(modelDesktop(row)&&row.cwd===target.cwd&&message?.stop_reason==='end_turn'&&row.uuid===current.lastAssistantUuid){
          const output=plainText(message.content,false)?.slice(0,4000);
          if(output?.trim()&&current.completedTurns===original.completedTurns!+1){
            const configurationRuntime=completedRuntimeConfiguration(row,ancestors,target.cwd);
            return {accepted:true,completed:true,output,...(configurationRuntime?{configurationRuntime}:{})};
          }
        }
        ancestors.set(row.uuid,row);
      }
      return current.completedTurns!>original.completedTurns!+1?{...ACCEPTED,unavailable:true}:ACCEPTED;
    })??UNAVAILABLE;
    if(observed.completed||observed.unavailable)finished=observed;
    return observed;
  }};
}
