import {join} from 'node:path';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';
import {DEVICE_CREDENTIAL_ROWS,deviceDecideAckText,type DeviceCredentialRowSpec} from './deviceKeyBackupCatalog';
import type {DeviceReturnAcknowledgement} from './deviceReturnCheck';

/**
 * 반납 점검's acknowledgements (S4, 2026-12-12): the person's tick on a `decide` row of the key table — 「확인했습니다 — <행>은(는)
 * 옮기지 않습니다 …」 — with the time. Before this, 반납 점검 kept no record of its own (only the 「커뮤니티 밖」 tick, which lives
 * in the screen), so this is one small file beside the backup manifests: `<appData>/device-backup/return-check.json`, 0600,
 * written atomically. It holds row ids, the sentence and a time — never a key, a value, a path or a device name.
 *
 * - Only a `decide` row of the catalog, and only with that row's sentence now, is accepted: the screen cannot record a sentence
 *   the person did not see, and an old tick stops counting when the row's wording (its meaning) changes.
 * - Undo removes the row's tick. Acknowledging or undoing moves, deletes or reads no key.
 * - An unreadable file reads as `null` (the screen says 「확인 기록을 읽지 못했습니다」 and asks again); the next tick replaces it —
 *   it holds nothing but these ticks, so nothing else is lost.
 * Reached only through `POST /api/device-backup {op:'return-ack'}` (app screen only; MCP and the phone never reach it).
 */
export const DEVICE_RETURN_ACK_FILE='return-check.json';
const MAX_ACKS=16,MAX_BYTES=16*1024;

export class DeviceReturnAckError extends Error {constructor(readonly code:string,message:string){super(message);this.name='DeviceReturnAckError';}}

function valid(value:unknown):value is {version:1;acknowledgements:DeviceReturnAcknowledgement[]}{
  if(!value||typeof value!=='object')return false;
  const v=value as {version?:unknown;acknowledgements?:unknown};
  return v.version===1&&Array.isArray(v.acknowledgements)&&v.acknowledgements.length<=MAX_ACKS&&v.acknowledgements.every(a=>{
    const x=a as Partial<DeviceReturnAcknowledgement>|null;
    return !!x&&typeof x.rowId==='string'&&x.rowId.length<=64&&typeof x.text==='string'&&x.text.length<=512&&typeof x.at==='string'&&!Number.isNaN(Date.parse(x.at));
  });
}

export class DeviceReturnAckStore {
  private readonly dir:string;
  private readonly file:string;
  constructor(appDataDir:string,private readonly catalog:readonly DeviceCredentialRowSpec[]=DEVICE_CREDENTIAL_ROWS,private readonly now:()=>Date=()=>new Date()){
    this.dir=join(appDataDir,'device-backup');this.file=join(this.dir,DEVICE_RETURN_ACK_FILE);
  }
  /** The recorded ticks; [] when there is no record yet, null when the record could not be read. */
  read():DeviceReturnAcknowledgement[]|null{
    let raw:string|null;
    try{raw=readPrivateFileStrict(this.file);}catch{return null;}
    if(raw===null)return pathEntryExists(this.file)?null:[];
    if(Buffer.byteLength(raw,'utf8')>MAX_BYTES)return null;
    try{const parsed=JSON.parse(raw);return valid(parsed)?parsed.acknowledgements.map(a=>({rowId:a.rowId,text:a.text,at:a.at})):null;}catch{return null;}
  }
  /** Record (`acknowledged:true`) or undo (`false`) one decide row's tick; returns the ticks now recorded. */
  set(input:{rowId:unknown;text:unknown;acknowledged:unknown}):DeviceReturnAcknowledgement[]{
    const spec=this.catalog.find(r=>r.move==='decide'&&r.id===input.rowId);
    if(!spec)throw new DeviceReturnAckError('DEVICE_RETURN_ACK_INVALID','확인할 수 있는 항목이 아닙니다. 「다시 확인」을 누르세요.');
    if(typeof input.acknowledged!=='boolean')throw new DeviceReturnAckError('DEVICE_RETURN_ACK_INVALID','확인 요청 형식을 확인하세요.');
    const text=deviceDecideAckText(spec);
    // The screen sends the sentence it showed: a different one (an older screen, a changed row) is not recorded.
    if(input.acknowledged&&input.text!==text)throw new DeviceReturnAckError('DEVICE_RETURN_ACK_STALE','확인 문장이 바뀌었습니다. 「다시 확인」을 누른 뒤 새 문장을 읽고 체크하세요.');
    const kept=(this.read()??[]).filter(a=>a.rowId!==spec.id&&this.catalog.some(r=>r.move==='decide'&&r.id===a.rowId));
    const next=input.acknowledged?[...kept,{rowId:spec.id,text,at:this.now().toISOString()}]:kept;
    try{writePrivateFileAtomically(this.dir,this.file,JSON.stringify({version:1,acknowledgements:next.slice(-MAX_ACKS)}));}
    catch{throw new DeviceReturnAckError('DEVICE_RETURN_ACK_WRITE_FAILED','확인을 저장하지 못했습니다. 다시 누르세요.');}
    return next;
  }
}
