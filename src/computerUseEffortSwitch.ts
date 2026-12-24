import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {isDesktopEffortMode,type DesktopEffortMode} from './workroomEffortMode';

/**
 * The person's one switch 「앱 에포트 자동 조절」 (2026-11-06). It replaces the per-connection form (AI connection,
 * target app, conversation, consent box): while on, every AI connected to this Mac may run the phase effort workflow and
 * names the target app and conversation itself; every screen check of src/computerUseEffort.ts still applies, and each
 * input still needs that connection's own Computer Use grant. It outlives an app restart, so it is a file.
 *
 * The mode is Auto ON when the person has no saved choice. Both Recommend and Off disable automatic input. Legacy
 * choices are preserved until the person saves a unified mode. An unreadable file is off (fail-closed) and says so
 * (`unreadable`), so the panel can tell the person instead of showing a plain 「꺼짐」. Being on does nothing by itself:
 * every input still needs Computer Use access and that connection's own grant. Another process of this user can edit
 * the file; that process already runs code here, so the file is not a boundary.
 */
export interface ComputerUseEffortSwitchStore {
  read():{enabled:boolean;unreadable:boolean;missing?:boolean;mode?:DesktopEffortMode};
  write(enabled:boolean):void;
  writeMode?(mode:DesktopEffortMode):void;
}
const FILE_MAX=1024;
export function parseComputerUseEffortSwitch(value:unknown):boolean|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>,keys=Object.keys(v);
  if(keys.length!==3||v.schemaVersion!==1||typeof v.enabled!=='boolean'||!Number.isSafeInteger(v.changedAt)||(v.changedAt as number)<0)return null;
  return v.enabled;
}
/** Read the former advice preference (and when it was last written) only until a unified mode has been saved. */
function legacyDesktopMode(path:string):{mode:'recommend'|'off';changedAt:number}|undefined {
  try {
    const info=statSync(path);
    if(!info.isFile()||info.size>4096)return;
    const value=JSON.parse(readFileSync(path,'utf8'));
    if(value?.version===1&&(value.mode==='recommend'||value.mode==='off'))return {mode:value.mode,changedAt:info.mtimeMs};
  }catch {}
}

/** Written whole (temp → rename, 0600). */
export function computerUseEffortSwitchFile(path:string,now:()=>number=Date.now):ComputerUseEffortSwitchStore{
  const legacyPath=join(dirname(path),'desktop-effort-advice.json');
  // Precedence (owner decision 2026-12-01): a v2 file always wins. A v1 switch and the former advice file: the newer
  // one wins — the v1 `changedAt` against the advice file's mtime (a tie keeps the advice file, as before). No v1 file:
  // the advice file. Before this the advice file always beat a v1 switch, even one the person saved after it.
  const fromLegacy=(enabled:boolean,missing=false,changedAt?:number)=>{
    const legacy=legacyDesktopMode(legacyPath);
    const preference=legacy&&(changedAt===undefined||legacy.changedAt>=changedAt)?legacy.mode:undefined;
    const mode=preference??(enabled?'auto':'recommend');
    return {enabled:mode==='auto',unreadable:false,mode,...(missing&&!preference?{missing:true}:{})} as const;
  };
  const unreadable={enabled:false,unreadable:true,mode:'off'} as const;
  const save=(value:object)=>{
    const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
    try{writeFileSync(temp,JSON.stringify({...value,changedAt:now()})+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path);}
    catch(error){try{unlinkSync(temp);}catch{}throw error;}
  };
  return {
    read(){
      let text:string;
      try{const info=statSync(path);if(!info.isFile()||info.size>FILE_MAX)return unreadable;text=readFileSync(path,'utf8');}
      catch(error){return (error as NodeJS.ErrnoException)?.code==='ENOENT'?fromLegacy(true,true):unreadable;}
      let value:unknown;try{value=JSON.parse(text);}catch{return unreadable;}
      if(value&&typeof value==='object'&&!Array.isArray(value)){
        const v=value as Record<string,unknown>;
        if(Object.keys(v).length===3&&v.schemaVersion===2&&isDesktopEffortMode(v.mode)&&Number.isSafeInteger(v.changedAt)&&(v.changedAt as number)>=0){
          return {enabled:v.mode==='auto',unreadable:false,mode:v.mode};
        }
      }
      const enabled=parseComputerUseEffortSwitch(value);
      return enabled===null?unreadable:fromLegacy(enabled,false,(value as {changedAt:number}).changedAt);
    },
    write(enabled){save({schemaVersion:1,enabled});},
    writeMode(mode){
      if(!isDesktopEffortMode(mode))throw Error('앱 에포트 모드를 확인하세요.');
      save({schemaVersion:2,mode});
    },
  };
}
/** For tests and hosts without an app data folder. On by default, like a missing file. */
export function computerUseEffortSwitchMemory(initial=true):ComputerUseEffortSwitchStore&{saved():boolean}{
  let saved=initial;
  return {read:()=>({enabled:saved,unreadable:false}),write:enabled=>{saved=enabled;},saved:()=>saved};
}

/**
 * Conversations a person changed by hand (2026-11-14): src/computerUseEffort.ts stops automatic effort for such a
 * conversation for every AI connection until the person turns the switch off and on. Kept in a file next to the switch
 * so an app restart or update does not hand that conversation back to the AI. A missing file is no stops; a file that
 * cannot be read or is not this format is reported (`unreadable`) and then every conversation stays stopped until the
 * person's off → on rewrites it. At most 256 entries, oldest first.
 */
export type ComputerUseEffortStop={bundleId:string;conversation:string;at:number};
export interface ComputerUseEffortStopsStore{read():{stops:ComputerUseEffortStop[];unreadable:boolean};write(stops:readonly ComputerUseEffortStop[]):void}
const STOPS_FILE_MAX=512*1024,STOPS_KEPT=256;
const stopText=(v:unknown,max:number)=>typeof v==='string'&&v.length>0&&v.length<=max;
export function parseComputerUseEffortStops(value:unknown):ComputerUseEffortStop[]|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==2||v.schemaVersion!==1||!Array.isArray(v.stops)||v.stops.length>STOPS_KEPT)return null;
  const stops:ComputerUseEffortStop[]=[];
  for(const item of v.stops){
    if(!item||typeof item!=='object'||Array.isArray(item))return null;
    const s=item as Record<string,unknown>;
    if(Object.keys(s).length!==3||!stopText(s.bundleId,200)||!stopText(s.conversation,300)||!Number.isSafeInteger(s.at)||(s.at as number)<0)return null;
    stops.push({bundleId:s.bundleId as string,conversation:s.conversation as string,at:s.at as number});
  }
  return stops;
}
/** Written whole (temp → rename, 0600), like the switch. */
export function computerUseEffortStopsFile(path:string):ComputerUseEffortStopsStore{
  return {
    read(){
      let text:string;
      try{const info=statSync(path);if(!info.isFile()||info.size>STOPS_FILE_MAX)return {stops:[],unreadable:true};text=readFileSync(path,'utf8');}
      catch(error){return {stops:[],unreadable:(error as NodeJS.ErrnoException)?.code!=='ENOENT'};}
      let value:unknown;try{value=JSON.parse(text);}catch{return {stops:[],unreadable:true};}
      const stops=parseComputerUseEffortStops(value);return stops?{stops,unreadable:false}:{stops:[],unreadable:true};
    },
    write(stops){
      const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
      try{writeFileSync(temp,JSON.stringify({schemaVersion:1,stops:stops.slice(-STOPS_KEPT).map(s=>({bundleId:s.bundleId,conversation:s.conversation,at:s.at}))})+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path);}
      catch(error){try{unlinkSync(temp);}catch{}throw error;}
    },
  };
}
/** For tests and hosts without an app data folder. */
export function computerUseEffortStopsMemory(initial:ComputerUseEffortStop[]=[]):ComputerUseEffortStopsStore&{saved():ComputerUseEffortStop[]}{
  let saved=[...initial];
  return {read:()=>({stops:[...saved],unreadable:false}),write:stops=>{saved=[...stops];},saved:()=>[...saved]};
}

/**
 * This host's own model picks (2026-12-14, v4411 real run): src/computerUseEffort.ts remembers for 10 minutes that a
 * conversation's model on screen is its own pick, so the next automatic boundary is not held as a person's change. An app
 * update restarts the sidecar right after such a pick; kept only in memory, the pick was forgotten and the next automatic
 * boundary on that conversation held until the person ran a turn. A missing or unreadable file is no picks (the boundary
 * then holds, as before). At most 64 entries; the caller drops the expired ones.
 */
export type ComputerUseEffortOwnPick={bundleId:string;conversation:string;modelId:string;model:string;at:number};
export interface ComputerUseEffortOwnPicksStore{read():ComputerUseEffortOwnPick[];write(picks:readonly ComputerUseEffortOwnPick[]):void}
const OWN_PICKS_FILE_MAX=64*1024,OWN_PICKS_KEPT=64;
export function parseComputerUseEffortOwnPicks(value:unknown):ComputerUseEffortOwnPick[]|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==2||v.schemaVersion!==1||!Array.isArray(v.picks)||v.picks.length>OWN_PICKS_KEPT)return null;
  const picks:ComputerUseEffortOwnPick[]=[];
  for(const item of v.picks){
    if(!item||typeof item!=='object'||Array.isArray(item))return null;
    const s=item as Record<string,unknown>;
    if(Object.keys(s).length!==5||!stopText(s.bundleId,200)||!stopText(s.conversation,300)||!stopText(s.modelId,128)||!stopText(s.model,100)
      ||!Number.isSafeInteger(s.at)||(s.at as number)<0)return null;
    picks.push({bundleId:s.bundleId as string,conversation:s.conversation as string,modelId:s.modelId as string,model:s.model as string,at:s.at as number});
  }
  return picks;
}
/** Written whole (temp → rename, 0600), like the stops. */
export function computerUseEffortOwnPicksFile(path:string):ComputerUseEffortOwnPicksStore{
  return {
    read(){
      try{const info=statSync(path);if(!info.isFile()||info.size>OWN_PICKS_FILE_MAX)return [];return parseComputerUseEffortOwnPicks(JSON.parse(readFileSync(path,'utf8')))??[];}
      catch{return [];}
    },
    write(picks){
      const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
      try{writeFileSync(temp,JSON.stringify({schemaVersion:1,picks:picks.slice(-OWN_PICKS_KEPT).map(p=>({bundleId:p.bundleId,conversation:p.conversation,modelId:p.modelId,model:p.model,at:p.at}))})+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path);}
      catch(error){try{unlinkSync(temp);}catch{}throw error;}
    },
  };
}
/** For tests and hosts without an app data folder. */
export function computerUseEffortOwnPicksMemory(initial:ComputerUseEffortOwnPick[]=[]):ComputerUseEffortOwnPicksStore&{saved():ComputerUseEffortOwnPick[]}{
  let saved=[...initial];
  return {read:()=>[...saved],write:picks=>{saved=[...picks];},saved:()=>[...saved]};
}

/**
 * The pair this host last confirmed on a conversation's closed picker (2026-12-14, v4420 real run). A routine boundary
 * after an effort-only phase compared the screen model with the last runtime turn's model (from before an earlier model
 * pick whose ten minutes had passed) and held as configuration-changed although AgentsToZ itself had confirmed that exact
 * pair a minute earlier; an app update restarting the sidecar also forgot such confirmations. Kept like the own picks: at
 * most 64 entries, the caller drops entries older than ten minutes and forgets one as soon as any input may change it.
 * A missing or unreadable file is no confirmations (the boundary then holds, as before).
 */
export type ComputerUseEffortConfirmed={bundleId:string;conversation:string;model:string;effort:string;at:number};
export interface ComputerUseEffortConfirmedStore{read():ComputerUseEffortConfirmed[];write(values:readonly ComputerUseEffortConfirmed[]):void}
const CONFIRMED_FILE_MAX=64*1024,CONFIRMED_KEPT=64;
export function parseComputerUseEffortConfirmed(value:unknown):ComputerUseEffortConfirmed[]|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==2||v.schemaVersion!==1||!Array.isArray(v.confirmed)||v.confirmed.length>CONFIRMED_KEPT)return null;
  const values:ComputerUseEffortConfirmed[]=[];
  for(const item of v.confirmed){
    if(!item||typeof item!=='object'||Array.isArray(item))return null;
    const s=item as Record<string,unknown>;
    if(Object.keys(s).length!==5||!stopText(s.bundleId,200)||!stopText(s.conversation,300)||!stopText(s.model,100)||!stopText(s.effort,20)
      ||!Number.isSafeInteger(s.at)||(s.at as number)<0)return null;
    values.push({bundleId:s.bundleId as string,conversation:s.conversation as string,model:s.model as string,effort:s.effort as string,at:s.at as number});
  }
  return values;
}
/** Written whole (temp → rename, 0600), like the own picks. */
export function computerUseEffortConfirmedFile(path:string):ComputerUseEffortConfirmedStore{
  return {
    read(){
      try{const info=statSync(path);if(!info.isFile()||info.size>CONFIRMED_FILE_MAX)return [];return parseComputerUseEffortConfirmed(JSON.parse(readFileSync(path,'utf8')))??[];}
      catch{return [];}
    },
    write(values){
      const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
      try{writeFileSync(temp,JSON.stringify({schemaVersion:1,confirmed:values.slice(-CONFIRMED_KEPT).map(c=>({bundleId:c.bundleId,conversation:c.conversation,model:c.model,effort:c.effort,at:c.at}))})+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path);}
      catch(error){try{unlinkSync(temp);}catch{}throw error;}
    },
  };
}
/** For tests and hosts without an app data folder. */
export function computerUseEffortConfirmedMemory(initial:ComputerUseEffortConfirmed[]=[]):ComputerUseEffortConfirmedStore&{saved():ComputerUseEffortConfirmed[]}{
  let saved=[...initial];
  return {read:()=>[...saved],write:values=>{saved=[...values];},saved:()=>[...saved]};
}
