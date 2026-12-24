import {lstatSync,opendirSync,realpathSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import type {ContextSession} from './contextSessionMemoryPath';
import {readLocalMetadataFile} from './localMetadataFile';
import {PASEO_AGENT_ID,PASEO_OPTION_ID,PASEO_SERVER_ID} from './paseoLaunchProtocol';

export {PASEO_AGENT_ID,PASEO_OPTION_ID,PASEO_SERVER_ID} from './paseoLaunchProtocol';
export const PASEO_DESKTOP_BUNDLE='sh.paseo.desktop';
const MAX_ENTRIES=512;
const PROJECT_DIRECTORY_INDEX_LIMIT=4096;
const MAX_AGENT_RECORD_BYTES=32*1024;
const DAY_MS=24*60*60_000;

export interface LinkedPaseoWorkspace {
  registrationId:string;
  workspaceId:string;
  targetId:string;
  configuration:{model:string;effort:string}|null;
}

export type PaseoLiveSession=Omit<ContextSession,'sourceAgent'|'cwd'>&{
  sourceAgent:'paseo';
  cwd:string;
  paseo:{serverId:string;agentId:string;provider:string;status:'working'|'idle'|'needs-answer'}&
    ({recordPath:string;linked?:never}|{recordPath?:never;linked:LinkedPaseoWorkspace});
};

const object=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const option=(value:unknown)=>typeof value==='string'&&PASEO_OPTION_ID.test(value)?value:null;

/** Where the Paseo desktop app is normally installed. `~/.paseo` is its state and outlives the app, so it proves nothing. */
export const paseoDesktopAppCandidates=(home:string):string[]=>['/Applications/Paseo.app',`${home}/Applications/Paseo.app`];
/** True when the app bundle is on this Mac: a usual place first, then Spotlight's answer for its bundle id (paths that exist). */
export async function paseoDesktopInstalled(home:string,exists:(path:string)=>boolean,find:()=>Promise<string[]>):Promise<boolean>{
  if(paseoDesktopAppCandidates(home).some(exists))return true;
  try{return (await find()).some(path=>path.endsWith('.app')&&exists(path));}catch{return false;}
}

function localDirectory(path:string):boolean {
  try{return lstatSync(path).isDirectory()&&realpathSync(path)===path;}catch{return false;}
}

export function readPaseoLocalServerId(home:string):string|null {
  if(!isAbsolute(home)||!localDirectory(home))return null;
  const id=readLocalMetadataFile(join(home,'server-id'),128)?.trim();
  return id&&PASEO_SERVER_ID.test(id)?id:null;
}

export function paseoLoopbackUrl(listen:unknown):string|null {
  if(typeof listen!=='string')return null;
  for(const entry of listen.split(',')){
    const match=/^(127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(entry.trim());
    if(match&&Number(match[2])>0&&Number(match[2])<=65535)return `ws://${match[1]}:${match[2]}/ws`;
  }
  return null;
}

export function paseoLoopbackEndpoint(home:string):string|null {
  try{
    const data=readLocalMetadataFile(join(home,'config.json'),32_768);
    return data?paseoLoopbackUrl(JSON.parse(data)?.daemon?.listen):null;
  }catch{return null;}
}

function readAgent(path:string,agentId:string){
  try{
    const source=readLocalMetadataFile(path,MAX_AGENT_RECORD_BYTES);
    const row=source?object(JSON.parse(source)):null;
    if(!row||row.id!==agentId||!option(row.provider)||typeof row.cwd!=='string'||!isAbsolute(row.cwd)
      ||row.internal===true||row.background===true||row.archivedAt!=null)return null;
    if(!['initializing','idle','running','error','closed'].includes(String(row.lastStatus)))return null;
    return row;
  }catch{return null;}
}

function recentProjectFiles(directory:string,readLimit:number):{names:string[];truncated:boolean}|null{
  const names:string[]=[],records=opendirSync(directory);
  try{
    for(let index=0;index<PROJECT_DIRECTORY_INDEX_LIMIT;index++){
      const file=records.readSync();
      if(!file)break;
      if(file.isFile()&&file.name.endsWith('.json')&&PASEO_AGENT_ID.test(file.name.slice(0,-5)))names.push(file.name);
    }
    if(records.readSync())return null;
  }finally{records.closeSync();}
  if(names.length<=readLimit)return {names,truncated:false};
  // File times prioritize a sample for the offline list. They cannot prove which conversation had the latest activity.
  const sample=names.flatMap(name=>{
    try{
      const info=lstatSync(join(directory,name));
      return info.isFile()&&info.size<=MAX_AGENT_RECORD_BYTES?[{name,modified:info.mtimeMs}]:[];
    }catch{return [];}
  }).sort((a,b)=>b.modified-a.modified||a.name.localeCompare(b.name)).slice(0,readLimit).map(row=>row.name);
  return {names:sample,truncated:true};
}

/** Sessions active within `maxAgeMs` (a day by default: the live list). */
export function readPaseoLiveSessions(home:string,now=Date.now(),maxAgeMs=DAY_MS,scope?:{cwd:string;provider?:string}):PaseoLiveSession[]{
  return readPaseoLiveSessionLookup(home,now,maxAgeMs,scope).sessions;
}

/** A scoped lookup marks a partial on-disk result so the open flow can consult the daemon. */
export function readPaseoLiveSessionLookup(home:string,now:number,maxAgeMs:number,scope?:{cwd:string;provider?:string})
  :{sessions:PaseoLiveSession[];indexIncomplete:boolean}{
  const empty={sessions:[],indexIncomplete:false};
  const server=readPaseoLocalServerId(home),root=join(home,'agents');
  if(!server||!localDirectory(root))return empty;
  let scopedCwd:string|undefined;
  if(scope){
    try{if(!isAbsolute(scope.cwd))return empty;scopedCwd=realpathSync(scope.cwd);}catch{return empty;}
  }
  const rows=new Map<string,PaseoLiveSession|null>();
  let remaining=MAX_ENTRIES;
  const readRow=(directory:string,name:string)=>{
    const agentId=name.slice(0,-5);
    const path=join(directory,name),record=readAgent(path,agentId);
    if(!record)return;
    if(rows.has(agentId)){rows.set(agentId,null);return;}
    rows.set(agentId,null);
    if(scopedCwd){
      if(scope?.provider!==undefined&&record.provider!==scope.provider)return;
      try{if(realpathSync(record.cwd as string)!==scopedCwd)return;}catch{return;}
    }
    const activity=record.lastActivityAt??record.updatedAt;
    const ageMs=typeof activity==='string'?now-Date.parse(activity):NaN;
    if(!Number.isFinite(ageMs)||ageMs<0||ageMs>=maxAgeMs)return;
    const title=typeof record.title==='string'?record.title.trim():'';
    const provider=option(record.provider)!;
    const status=record.attentionReason==='permission'?'needs-answer':
      (record.lastStatus==='running'||record.lastStatus==='initializing')&&ageMs<3*60_000?'working':'idle';
    rows.set(agentId,{sessionId:`${server}:${agentId}`,sourceAgent:'paseo',cwd:record.cwd as string,
      threadTitle:`Paseo · ${title||provider}`,modelId:option(object(record.config)?.model),modelName:null,
      windowSize:null,usedPercent:null,remainingPercent:null,usedTokens:null,costUsd:null,ageMs,
      state:status==='working'?'active':'idle',clientLabel:'Paseo',surfaceKind:'desktop-app',surfaceLabel:'Paseo',surfaceDetail:null,
      paseo:{serverId:server,agentId,provider,recordPath:path,status}});
  };
  const scanProject=(directory:string)=>{
    if(!localDirectory(directory))return;
    const records=opendirSync(directory);
    try{
      while(remaining>0){
        const file=records.readSync();if(!file)break;remaining--;
        if(file.isFile()&&file.name.endsWith('.json')&&PASEO_AGENT_ID.test(file.name.slice(0,-5)))readRow(directory,file.name);
      }
    }finally{records.closeSync();}
  };
  // Paseo's POSIX store strips the root and replaces separators with dashes.
  // The name only prioritizes a directory; the record's resolved cwd still selects the project.
  const preferred=scopedCwd?.replace(/^\/+/, '').replaceAll('/','-')??'';
  let projectTruncated=false;
  try{
    if(preferred&&preferred!=='.'&&preferred!=='..'&&localDirectory(join(root,preferred))){
      remaining--;
      const directory=join(root,preferred);
      const files=recentProjectFiles(directory,remaining);
      if(files===null)return {sessions:[],indexIncomplete:true};
      projectTruncated=files.truncated;
      for(const name of files.names){
        remaining--;
        readRow(directory,name);
      }
    }
    const directories=opendirSync(root);
    try{
      while(remaining>0){
        const entry=directories.readSync();if(!entry)break;
        if(entry.name===preferred)continue;
        remaining--;
        if(entry.isDirectory())scanProject(join(root,entry.name));
      }
    }finally{directories.closeSync();}
  }catch{return empty;}
  if(readPaseoLocalServerId(home)!==server)return empty;
  const sessions=[...rows.values()].filter((row):row is PaseoLiveSession=>row!==null)
    .sort((a,b)=>a.ageMs-b.ageMs||a.sessionId.localeCompare(b.sessionId)).slice(0,64);
  return {sessions,indexIncomplete:projectTruncated};
}

function boundAgent(home:string,target:PaseoLiveSession){
  const {serverId:server,agentId,provider,recordPath}=target.paseo;
  if(!recordPath)return null;
  const directory=join(recordPath,'..');
  if(readPaseoLocalServerId(home)!==server||target.sessionId!==`${server}:${agentId}`||!PASEO_AGENT_ID.test(agentId)
    ||!directory.startsWith(join(home,'agents')+'/')||!localDirectory(directory)||recordPath!==join(directory,`${agentId}.json`))return null;
  const row=readAgent(recordPath,agentId);
  if(!row||row.provider!==provider)return null;
  try{return realpathSync(row.cwd as string)===realpathSync(target.cwd)&&readPaseoLocalServerId(home)===server?row:null;}
  catch{return null;}
}

export function readPaseoLiveConfiguration(home:string,target:PaseoLiveSession):{model:string;effort:string}|null {
  if(target.paseo.linked)return target.paseo.linked.configuration;
  const config=object(boundAgent(home,target)?.config);
  const model=option(config?.model),effort=option(config?.thinkingOptionId);
  return model&&effort?{model,effort}:null;
}

/** The vendor deep link contains the server and agent IDs. A successful dispatch opens the app;
 *  the caller still needs composer-level confirmation before any input. */
export function paseoLiveOpenUrl(home:string,target:PaseoLiveSession):string|null {
  const {serverId,agentId,linked}=target.paseo;
  if(linked){
    // Linked rows come from the fresh, scoped inventory. The turn also rechecks the live route.
    if(!PASEO_SERVER_ID.test(serverId)||!PASEO_AGENT_ID.test(agentId)||target.sessionId!==`${serverId}:${agentId}`)return null;
  }else if(!boundAgent(home,target))return null;
  return `paseo://h/${serverId}/agent/${agentId}`;
}
