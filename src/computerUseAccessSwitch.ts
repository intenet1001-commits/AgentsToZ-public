import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';

/**
 * The person's Computer Use access switch (도구 및 설정 → 컴퓨터 유즈, 2026-11-14): 「인증·동의는 한 번, 끌 때까지」. Until
 * now it lived in memory and an app restart turned it off, so the person switched it on again after every update. It is a
 * file in app data now (`computer-use-access.json`, `{schemaVersion:1, enabled, changedAt}`), written whole and 0600,
 * like src/computerUseEffortSwitch.ts.
 *
 * Off by default, unlike the effort switch: a missing file means the person never turned it on. A file that cannot be
 * read or is not this format is off too (fail-closed) and says so (`unreadable`), so the panel and the AI's guidance can
 * tell the person instead of showing a plain 「꺼짐」. Only the whole-Mac mode is saved as on: an app mode names one
 * process generation, which a restart cannot bring back, and restoring it as the whole Mac would widen it — so turning
 * an app mode on saves `enabled:false`. Being on grants nothing by itself: every action still needs a grant the person
 * approved in AgentsToZ Control (or the standing allowance they turned on there with Touch ID). Another process of this
 * user can edit the file; that process already runs code here, so the file is not a boundary.
 */
export const COMPUTER_USE_ACCESS_FILE='computer-use-access.json';
export type ComputerUseAccessSwitchRead={enabled:boolean;unreadable:boolean;missing?:boolean;changedAt?:number};
export interface ComputerUseAccessSwitchStore{read():ComputerUseAccessSwitchRead;write(enabled:boolean):void}
const FILE_MAX=1024;
export function parseComputerUseAccessSwitch(value:unknown):boolean|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>,keys=Object.keys(v);
  if(keys.length!==3||v.schemaVersion!==1||typeof v.enabled!=='boolean'||!Number.isSafeInteger(v.changedAt)||(v.changedAt as number)<0)return null;
  return v.enabled;
}
/** Written whole (temp → rename, 0600). A missing file is off. */
export function computerUseAccessSwitchFile(path:string,now:()=>number=Date.now):ComputerUseAccessSwitchStore{
  return {
    read(){
      let text:string;
      try{const info=statSync(path);if(!info.isFile()||info.size>FILE_MAX)return {enabled:false,unreadable:true};text=readFileSync(path,'utf8');}
      catch(error){return (error as NodeJS.ErrnoException)?.code==='ENOENT'?{enabled:false,unreadable:false,missing:true}:{enabled:false,unreadable:true};}
      let value:unknown;try{value=JSON.parse(text);}catch{return {enabled:false,unreadable:true};}
      const enabled=parseComputerUseAccessSwitch(value);return enabled===null?{enabled:false,unreadable:true}:{enabled,unreadable:false,changedAt:(value as {changedAt:number}).changedAt};
    },
    write(enabled){
      const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
      try{writeFileSync(temp,JSON.stringify({schemaVersion:1,enabled,changedAt:now()})+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path);}
      catch(error){try{unlinkSync(temp);}catch{}throw error;}
    },
  };
}
/** For tests and hosts without an app data folder. Off by default, like a missing file. */
export function computerUseAccessSwitchMemory(initial=false):ComputerUseAccessSwitchStore&{saved():boolean}{
  let saved=initial;
  return {read:()=>({enabled:saved,unreadable:false}),write:enabled=>{saved=enabled;},saved:()=>saved};
}
