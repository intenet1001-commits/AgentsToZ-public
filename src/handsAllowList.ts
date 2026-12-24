import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {HANDS_ALLOW_ROLES,notAllowable,type HandsAllowEntry} from './handsVerifiedSkip';

/**
 * The person's Hands allow list (「이 앱의 이 버튼은 다시 묻지 마」, 2026-12-20): app data `hands-allow-list.json`, this Mac
 * only. It never goes to a phone, another Mac or the cloud. Written whole (temp → rename, 0600), like
 * src/computerUseAccessSwitch.ts. A file that cannot be read is empty (fail-closed: every question is asked again) and says
 * so (`unreadable`), so the panel can tell the person. Another process of this user can edit the file; that process already
 * runs code here, so the file is not a boundary — what keeps an AI out is that no AI tool and no agent route adds to it:
 * only the Computer Use panel's management route does, from a press the person confirmed by voice (src/handsAgent.ts
 * `confirmed`).
 */
export const HANDS_ALLOW_FILE='hands-allow-list.json';
export const HANDS_ALLOW_DAYS=[7,30,90] as const;
export const HANDS_ALLOW_DEFAULT_DAYS=30;
const MAX_ENTRIES=200,FILE_MAX=128*1024,DAY=86_400_000;
export type HandsAllowRead={entries:HandsAllowEntry[];unreadable:boolean};
export interface HandsAllowListStore {read():HandsAllowRead;write(entries:HandsAllowEntry[]):void}

const text=(v:unknown,max:number)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const time=(v:unknown)=>Number.isSafeInteger(v)&&(v as number)>=0;
export function parseHandsAllowEntry(v:unknown):HandsAllowEntry|null{
  if(!v||typeof v!=='object'||Array.isArray(v))return null;
  const e=v as Record<string,unknown>,keys=['id','bundleId','app','role','label','dialog','createdAt','expiresAt'];
  if(Object.keys(e).length!==keys.length||!keys.every(k=>k in e))return null;
  if(!text(e.id,64)||!/^[0-9a-f-]{36}$/.test(e.id as string)||!text(e.bundleId,255)||!text(e.app,120)||!(HANDS_ALLOW_ROLES as readonly unknown[]).includes(e.role)||!text(e.label,60)
    ||typeof e.dialog!=='boolean'||!time(e.createdAt)||!(e.expiresAt===null||time(e.expiresAt)))return null;
  return e as unknown as HandsAllowEntry;
}
export function parseHandsAllowList(value:unknown):HandsAllowEntry[]|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==2||v.schemaVersion!==1||!Array.isArray(v.entries)||v.entries.length>MAX_ENTRIES)return null;
  const entries=v.entries.map(parseHandsAllowEntry);
  return entries.every(Boolean)?entries as HandsAllowEntry[]:null;
}
export function handsAllowListFile(path:string):HandsAllowListStore{
  return {
    read(){
      let raw:string;
      try{const info=statSync(path);if(!info.isFile()||info.size>FILE_MAX)return {entries:[],unreadable:true};raw=readFileSync(path,'utf8');}
      catch(error){return {entries:[],unreadable:(error as NodeJS.ErrnoException)?.code!=='ENOENT'};}
      let value:unknown;try{value=JSON.parse(raw);}catch{return {entries:[],unreadable:true};}
      const entries=parseHandsAllowList(value);return entries?{entries,unreadable:false}:{entries:[],unreadable:true};
    },
    write(entries){
      const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
      try{writeFileSync(temp,JSON.stringify({schemaVersion:1,entries})+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path);}
      catch(error){try{unlinkSync(temp);}catch{}throw error;}
    },
  };
}
export function handsAllowListMemory(initial:HandsAllowEntry[]=[]):HandsAllowListStore{
  let saved=[...initial];
  return {read:()=>({entries:[...saved],unreadable:false}),write:entries=>{saved=[...entries];}};
}
/** What the engine reads before a question: live entries only. An unreadable file gives none. */
export function liveHandsAllowEntries(store:HandsAllowListStore|undefined,now:number):HandsAllowEntry[]{
  if(!store)return [];
  try{return store.read().entries.filter(e=>e.expiresAt===null||e.expiresAt>now);}catch{return [];}
}
/**
 * Adds the person's choice. `days` null keeps it until removed. The same app, role, name and dialog replaces the older entry;
 * expired entries are dropped on the way. Refuses the never-skip kinds (src/handsVerifiedSkip.ts `notAllowable`).
 */
export function addHandsAllowEntry(store:HandsAllowListStore,press:{bundleId:string;app:string;role:string;label:string;dialog:boolean},days:number|null,now:number):HandsAllowEntry{
  if(days!==null&&!(HANDS_ALLOW_DAYS as readonly number[]).includes(days))throw Error('기간을 확인하세요.');
  const why=notAllowable(press);
  if(why)throw Error('이 버튼은 다시 묻지 않게 할 수 없습니다. 돈·보내기·공유·보안·기기 조작은 항상 묻습니다.');
  const read=store.read();
  if(read.unreadable)throw Error('저장된 목록을 읽지 못해 바꾸지 않았습니다.');
  const entry:HandsAllowEntry={id:randomUUID(),bundleId:press.bundleId,app:press.app.slice(0,120),role:press.role,label:press.label,dialog:press.dialog,createdAt:now,expiresAt:days===null?null:now+days*DAY};
  const kept=read.entries.filter(e=>(e.expiresAt===null||e.expiresAt>now)&&!(e.bundleId.toLowerCase()===entry.bundleId.toLowerCase()&&e.role===entry.role&&e.label===entry.label&&e.dialog===entry.dialog));
  if(kept.length>=MAX_ENTRIES)throw Error('목록이 가득 찼습니다. 쓰지 않는 항목을 지운 뒤 다시 하세요.');
  store.write([...kept,entry]);
  return entry;
}
export function removeHandsAllowEntry(store:HandsAllowListStore,id:string):boolean{
  const read=store.read();
  if(read.unreadable)throw Error('저장된 목록을 읽지 못해 바꾸지 않았습니다.');
  const kept=read.entries.filter(e=>e.id!==id);
  if(kept.length===read.entries.length)return false;
  store.write(kept);return true;
}
