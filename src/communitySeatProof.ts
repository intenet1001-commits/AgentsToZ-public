/**
 * The sidecar's half of a seat write (src-tauri/src/community_seat_write.rs): only the app process that started this sidecar
 * holds the key, and it signs a write only after the Mac owner confirmed it with Touch ID, Watch or the Mac password.
 * A request without a valid, fresh, unused proof is refused before anything reaches the database. Server-only.
 */
import {createHmac,timingSafeEqual} from 'node:crypto';

export const SEAT_WRITE_OPERATIONS=['seat-create','seat-assign','seat-vacate','seat-remove','seat-alias','senior-candidates','hall-schedule-save'] as const;
export type SeatWriteOperation=typeof SEAT_WRITE_OPERATIONS[number];
export const SEAT_PROOF_WINDOW_MS=60_000;

export function seatProofMessage(operation:string,issuedAt:number,nonce:string,argsJson:string){return `seat-v1\n${operation}\n${issuedAt}\n${nonce}\n${argsJson}`;}
export function seatProof(key:Buffer,operation:string,issuedAt:number,nonce:string,argsJson:string){
  return createHmac('sha256',key).update(seatProofMessage(operation,issuedAt,nonce,argsJson),'utf8').digest('hex');
}
export class SeatProofError extends Error{constructor(readonly code:string,message:string){super(message);}}
const refuse=()=>new SeatProofError('COMMUNITY_SEAT_OWNER_REQUIRED','자리는 이 Mac의 AgentsToZ 앱 화면에서 Touch ID나 Mac 암호로 확인한 뒤에만 바꿀 수 있습니다.');

export class SeatProofVerifier {
  private readonly used=new Map<string,number>();
  constructor(private readonly key:Buffer|null,private readonly now:()=>number=Date.now){}
  get available(){return this.key!==null;}
  /** The write it proves, or a refusal. A nonce is taken only by a valid proof. */
  verify(body:Record<string,unknown>):{operation:SeatWriteOperation;args:Record<string,unknown>}{
    if(!this.key)throw refuse();
    const {seatOperation:operation,argsJson,issuedAt,nonce,proof}=body;
    if(typeof operation!=='string'||!(SEAT_WRITE_OPERATIONS as readonly string[]).includes(operation)||typeof argsJson!=='string'||argsJson.length>4096
      ||typeof issuedAt!=='number'||!Number.isSafeInteger(issuedAt)||typeof nonce!=='string'||!/^[0-9a-f]{32}$/.test(nonce)
      ||typeof proof!=='string'||!/^[0-9a-f]{64}$/.test(proof))throw refuse();
    const expected=Buffer.from(seatProof(this.key,operation,issuedAt,nonce,argsJson),'hex');
    if(!timingSafeEqual(expected,Buffer.from(proof,'hex')))throw refuse();
    const now=this.now();
    if(Math.abs(now-issuedAt)>SEAT_PROOF_WINDOW_MS)throw new SeatProofError('COMMUNITY_SEAT_OWNER_EXPIRED','본인 확인(Touch ID·Mac 암호)이 오래되어 자리를 바꾸지 않았습니다. 다시 눌러 주세요.');
    for(const [n,at] of this.used)if(now-at>2*SEAT_PROOF_WINDOW_MS)this.used.delete(n);
    if(this.used.has(nonce))throw refuse();
    let args:unknown;try{args=JSON.parse(argsJson);}catch{throw refuse();}
    if(!args||typeof args!=='object'||Array.isArray(args))throw refuse();
    this.used.set(nonce,now);
    return {operation:operation as SeatWriteOperation,args:args as Record<string,unknown>};
  }
}
/** The app process's key, read once: from the inherited descriptor when the app supplied one, else (Windows) from the
 *  environment. Anything else is no key (a dev server cannot change seats). */
export function seatOwnerKey(inherited:{supplied:boolean;seatOwner:string|null},env:Record<string,string|undefined>):Buffer|null{
  const raw=inherited.supplied?inherited.seatOwner:env.PORTMGR_SEAT_OWNER_KEY;delete env.PORTMGR_SEAT_OWNER_KEY;
  return raw&&/^[0-9a-f]{64}$/.test(raw)?Buffer.from(raw,'hex'):null;
}
