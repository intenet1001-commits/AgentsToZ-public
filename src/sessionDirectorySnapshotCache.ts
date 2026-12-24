/**
 * The 대화 세션 tab's last device snapshots, mirrored in this window's memory (B0, 2026-12-06). Other screens (the main
 * window's palette) draw them at once instead of waiting for a fresh read: they only `read()` and `subscribe()`; nothing
 * here sends a request, and nothing reaches disk or browser storage. Writing is the directory's alone (`publish`).
 *
 * A snapshot is display data — opening a session still goes through the directory (`requestWorkroomSessionOpen`), which
 * re-reads that device and checks its owner first.
 */
import type {SessionDirectorySnapshot} from './workroomSessionDirectoryModel';

export interface SessionDirectorySnapshotCacheValue {
  snapshots:readonly SessionDirectorySnapshot[];
  /** When the directory last published (ms); 0 before the first. */
  publishedAt:number;
}

const EMPTY:SessionDirectorySnapshotCacheValue=Object.freeze({snapshots:Object.freeze([]) as readonly SessionDirectorySnapshot[],publishedAt:0});
let current:SessionDirectorySnapshotCacheValue=EMPTY;
let lastSource:readonly SessionDirectorySnapshot[]|null=null;
const listeners=new Set<()=>void>();

/** The last published snapshots (an empty list before the directory first loads). */
export function readSessionDirectorySnapshots():SessionDirectorySnapshotCacheValue{return current;}

/** Called after each publish. Returns the unsubscribe. */
export function subscribeSessionDirectorySnapshots(listener:()=>void):()=>void{
  listeners.add(listener);
  return()=>{listeners.delete(listener);};
}

/** The directory's mirror of its own state. A screen showing nothing new is not told again. */
export function publishSessionDirectorySnapshots(snapshots:readonly SessionDirectorySnapshot[],now:number=Date.now()):void{
  if(snapshots===lastSource)return;
  lastSource=snapshots;
  current=Object.freeze({snapshots:Object.freeze([...snapshots]),publishedAt:now});
  for(const listener of [...listeners]){try{listener();}catch{/* one screen's failure does not stop the others */}}
}

/** How old the mirror is, for 「N분 전 목록」; Infinity before the first publish. Pure. */
export function sessionDirectorySnapshotAge(value:SessionDirectorySnapshotCacheValue,now:number=Date.now()):number{
  return value.publishedAt?Math.max(0,now-value.publishedAt):Infinity;
}

/** Tests only. */
export function resetSessionDirectorySnapshotsForTests():void{current=EMPTY;lastSource=null;listeners.clear();}
