/**
 * The 「찾기」 palette's session rows (desktop plan #3 integration, 2026-12-06) — the pure part. It adapts what the 대화
 * 세션 tab already holds (B0's snapshot mirror, src/sessionDirectorySnapshotCache.ts) and this Mac's saved conversations
 * into `PaletteSessionItem` rows, using the same merge and order as the 「시간순」 view (src/sessionHistoryModel.ts).
 *
 * - A row carries screen text and an opaque key only (`s1`, `s2`, …). The open target — device key, owner, session ID,
 *   or a saved conversation's ID — stays in this module's map, so nothing on a palette row can be sent anywhere.
 * - Opening goes through the directory (`requestWorkroomSessionOpen`), which re-reads that device and checks its owner
 *   first. A target the directory would refuse to parse is never listed (the click would vanish).
 * - An ended session is a 「지난 대화」 row like a saved one; only running and needs-attention sessions are 「실행 중인 세션」.
 */
import type {PaletteSessionItem} from './commandPaletteModel';
import {SESSION_HISTORY_STATUS_LABEL,sessionHistoryRows} from './sessionHistoryModel';
import {sessionDirectoryDeviceKey,type SessionDirectorySnapshot} from './workroomSessionDirectoryModel';
import {workroomSessionOpenRequest,type WorkroomConversationOpenTarget,type WorkroomSessionOpenTarget} from './workroomSessionOpenRequest';
import type {WorkroomActivityView} from './workroomActivityProtocol';
import type {WorkroomConversation} from './workroomConversationProtocol';

export type PaletteSessionOpenTarget=WorkroomSessionOpenTarget|WorkroomConversationOpenTarget;

export interface PaletteSessionViewInput {
  snapshots:readonly SessionDirectorySnapshot[];
  /** This Mac's saved conversations (first page); null when not read. */
  records:readonly WorkroomConversation[]|null;
  /** This Mac's activity long-poll (the same one the sidebar reads). */
  activity?:ReadonlyMap<string,WorkroomActivityView>;
  /** 「이 Mac」 (or 「이 기기」) for this device's rows. */
  localLabel:string;
  now?:number;
}
export interface PaletteSessionView {
  items:PaletteSessionItem[];
  /** Opaque row key → what the directory is asked to open. */
  targets:ReadonlyMap<string,PaletteSessionOpenTarget>;
}

/** Opaque, stable keys for one palette session: the same row keeps its key while the list streams in. */
export function createPaletteSessionKeys():(rowKey:string)=>string{
  const keys=new Map<string,string>();let next=0;
  return rowKey=>{let key=keys.get(rowKey);if(!key){key=`s${++next}`;keys.set(rowKey,key);}return key;};
}

/** The palette's session rows, newest first, and their open targets. Pure. */
export function paletteSessionView(input:PaletteSessionViewInput,keyOf:(rowKey:string)=>string):PaletteSessionView{
  const now=input.now??Date.now();
  const owners=new Map(input.snapshots.map(snapshot=>[sessionDirectoryDeviceKey(snapshot.device),snapshot.device.deviceId]));
  const items:PaletteSessionItem[]=[];
  const targets=new Map<string,PaletteSessionOpenTarget>();
  for(const row of sessionHistoryRows({snapshots:input.snapshots,records:input.records,activity:input.activity})){
    let target:PaletteSessionOpenTarget;
    if(row.kind==='live'){
      const deviceId=owners.get(row.deviceKey);
      if(!deviceId)continue;
      target={deviceKey:row.deviceKey,deviceId,sessionId:row.session.id};
    }else target={conversationId:row.record.id};
    // The directory's own parser: a target it would drop is not offered.
    if(!workroomSessionOpenRequest({...target,nonce:1,requestedAt:now},now))continue;
    const key=keyOf(row.key);
    targets.set(key,target);
    items.push({
      key,
      kind:row.kind==='live'&&row.status!=='ended'?'live':'past',
      title:row.title,
      project:row.project,
      device:row.local?input.localLabel:row.deviceLabel,
      status:SESSION_HISTORY_STATUS_LABEL[row.status],
      at:row.at>0?row.at:null,
    });
  }
  return {items,targets};
}

/**
 * This Mac's freshest list: the palette's own read when it is newer than the mirror's, else the mirror's; another
 * device's list only from the mirror (the palette never asks another Mac). Pure.
 */
export function mergePaletteSnapshots(mirror:readonly SessionDirectorySnapshot[],own:SessionDirectorySnapshot|null):SessionDirectorySnapshot[]{
  const mirrored=mirror.find(snapshot=>snapshot.device.local)??null;
  const local=!own?mirrored:!mirrored?own:own.observedAt&&(own.observedAt>=(mirrored.observedAt??0))?own:mirrored;
  return [...(local?[local]:[]),...mirror.filter(snapshot=>!snapshot.device.local)];
}

/** Whether the palette reads this Mac's list itself on open: the mirror has none, or it is older than this. */
export const PALETTE_LOCAL_FRESH_MS=15_000;
export function paletteNeedsLocalRead(mirror:readonly SessionDirectorySnapshot[],now:number):boolean{
  const local=mirror.find(snapshot=>snapshot.device.local);
  return !local?.observedAt||now-local.observedAt>PALETTE_LOCAL_FRESH_MS;
}

export interface PaletteSessionNotesInput {
  snapshots:readonly SessionDirectorySnapshot[];
  /** The palette's own read of this Mac is running. */
  refreshing:boolean;
  /** The palette's own read of this Mac failed while an older list is still shown. */
  localStale:boolean;
  /** How old the directory's mirror is (ms); Infinity when the 대화 세션 tab has never listed. */
  mirrorAge:number;
  history:'idle'|'loading'|'loaded'|'failed';
  /** Other community devices this Mac knows of (the dock's roster). With none, no line suggests their sessions. */
  peerCount?:number;
}

/** The status lines under the palette's list. Nothing missing is ever shown as 「없음」. Pure. */
export function paletteSessionNotes(input:PaletteSessionNotesInput):string[]{
  const notes:string[]=[];
  if(input.refreshing||input.history==='loading')notes.push('세션을 새로 읽는 중…');
  // A failed refresh keeps the device's last list (SessionDirectoryInventory keeps the prior sessions): say so instead of
  // calling sessions that are on screen 「빠져 있습니다」 (integration review F4).
  const failed=input.snapshots.filter(snapshot=>!!snapshot.error);
  const kept=failed.filter(snapshot=>snapshot.sessions.length>0).length,missing=failed.length-kept;
  if(missing)notes.push(`기기 ${missing}대를 읽지 못했습니다 — 그 기기의 세션은 빠져 있습니다`);
  if(kept)notes.push(`기기 ${kept}대를 새로 읽지 못했습니다 — 그 기기는 마지막으로 읽은 목록입니다`);
  if(input.localStale)notes.push('이 기기의 세션을 새로 읽지 못해 마지막 목록을 보여 줍니다');
  // Only where other devices exist: a single Mac would be told about sessions it never has (F5).
  if(!Number.isFinite(input.mirrorAge)){if((input.peerCount??0)>0)notes.push('다른 기기의 세션은 「대화 세션」 탭을 한 번 연 뒤부터 보입니다');}
  else if(input.snapshots.some(snapshot=>!snapshot.device.local)&&input.mirrorAge>=60_000)
    notes.push(`다른 기기 목록은 ${Math.floor(input.mirrorAge/60_000)}분 전 것입니다`);
  if(input.history==='failed')notes.push('저장된 대화를 불러오지 못했습니다 — 「대화 세션」 탭의 「시간순」에서 다시 확인하세요');
  return notes;
}
