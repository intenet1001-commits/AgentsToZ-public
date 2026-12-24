/**
 * The sidecar's half of the owner confirmation for 인증키 백업 파일 export and import (src-tauri/src/device_key_backup.rs).
 * Main asks macOS for the owner (Touch ID, Watch or the Mac password), then signs
 * `key-backup-v1\n<operation>\n<issuedAt>\n<nonce>\n<argsJson>` with the per-process owner key the seat writes use
 * (src-tauri/src/community_seat_write.rs) — under its own label, so a seat or screen-scope proof never stands in for it.
 * A proof is fresh for 60 s and each nonce is taken once. Without the key (dev server, Windows) every proof is refused.
 * Server-only.
 */
import {createHmac,timingSafeEqual} from 'node:crypto';

export const DEVICE_KEY_BACKUP_OWNER_OPERATIONS=['export','import'] as const;
export type DeviceKeyBackupOwnerOperation=typeof DEVICE_KEY_BACKUP_OWNER_OPERATIONS[number];
export const DEVICE_KEY_BACKUP_PROOF_WINDOW_MS=60_000;
/** The signed arguments carry the file text and the passphrase: the route's own body limit. */
export const DEVICE_KEY_BACKUP_ARGS_MAX_BYTES=3*1024*1024;

export function deviceKeyBackupProofMessage(operation:string,issuedAt:number,nonce:string,argsJson:string){
  return `key-backup-v1\n${operation}\n${issuedAt}\n${nonce}\n${argsJson}`;
}
export function deviceKeyBackupProof(key:Buffer,operation:string,issuedAt:number,nonce:string,argsJson:string){
  return createHmac('sha256',key).update(deviceKeyBackupProofMessage(operation,issuedAt,nonce,argsJson),'utf8').digest('hex');
}
export class DeviceKeyBackupProofError extends Error{constructor(readonly code:string,message:string){super(message);this.name='DeviceKeyBackupProofError';}}
export const DEVICE_KEY_BACKUP_OWNER_REQUIRED='인증키 백업 파일은 설치한 Mac의 AgentsToZ 앱 화면에서 Touch ID(또는 Mac 암호)로 확인한 뒤에만 만들고 가져올 수 있습니다.';
const refuse=()=>new DeviceKeyBackupProofError('KEY_BACKUP_OWNER_REQUIRED',DEVICE_KEY_BACKUP_OWNER_REQUIRED);

export class DeviceKeyBackupProofVerifier {
  private readonly used=new Map<string,number>();
  constructor(private readonly key:Buffer|null,private readonly now:()=>number=Date.now){}
  get available(){return this.key!==null;}
  /** The operation and arguments it proves, or a refusal. A nonce is taken only by a valid proof. */
  verify(body:Record<string,unknown>):{operation:DeviceKeyBackupOwnerOperation;args:Record<string,unknown>}{
    if(!this.key)throw refuse();
    const {op:operation,argsJson,issuedAt,nonce,proof}=body;
    if(typeof operation!=='string'||!(DEVICE_KEY_BACKUP_OWNER_OPERATIONS as readonly string[]).includes(operation)||typeof argsJson!=='string'
      ||argsJson.length>DEVICE_KEY_BACKUP_ARGS_MAX_BYTES||typeof issuedAt!=='number'||!Number.isSafeInteger(issuedAt)
      ||typeof nonce!=='string'||!/^[0-9a-f]{32}$/.test(nonce)||typeof proof!=='string'||!/^[0-9a-f]{64}$/.test(proof))throw refuse();
    const expected=Buffer.from(deviceKeyBackupProof(this.key,operation,issuedAt,nonce,argsJson),'hex');
    if(!timingSafeEqual(expected,Buffer.from(proof,'hex')))throw refuse();
    const now=this.now();
    if(Math.abs(now-issuedAt)>DEVICE_KEY_BACKUP_PROOF_WINDOW_MS)throw new DeviceKeyBackupProofError('KEY_BACKUP_OWNER_EXPIRED','소유자 확인이 오래되어 실행하지 않았습니다. 다시 눌러 주세요.');
    for(const [n,at] of this.used)if(now-at>2*DEVICE_KEY_BACKUP_PROOF_WINDOW_MS)this.used.delete(n);
    if(this.used.has(nonce))throw refuse();
    let args:unknown;try{args=JSON.parse(argsJson);}catch{throw refuse();}
    if(!args||typeof args!=='object'||Array.isArray(args))throw refuse();
    this.used.set(nonce,now);
    return {operation:operation as DeviceKeyBackupOwnerOperation,args:args as Record<string,unknown>};
  }
}
