/**
 * The sidecar's half of the external AI owner gate (src-tauri/src/external_ai_owner.rs). Main signs
 * `<label>\n<service>\n<operation>\n<issuedAt>\n<nonce>\n<argsJson>` with a key only Main and this sidecar hold:
 * - `ext-ai-v1` after the owner's Touch ID / Watch / Mac password sheet: on, arm, add-key, remove-key, reorder, set-key,
 *   acknowledge;
 * - `ext-ai-ui-v1` with no sheet, for a focused main window only: check and cleanup (비평 2).
 * Each label authorizes only its own operations. A proof is fresh for 60 s and each nonce is taken once. Without the key
 * (dev server, Windows, an unverified Main) every proof is refused. Server-only.
 */
import {createHmac,timingSafeEqual} from 'node:crypto';
import {EXTERNAL_AI_MESSAGES,EXTERNAL_AI_OWNER_OPERATIONS,EXTERNAL_AI_UI_OPERATIONS,isExternalAiServiceId,
  type ExternalAiOwnerOperation,type ExternalAiServiceId,type ExternalAiUiOperation} from './protocol';

export const EXTERNAL_AI_PROOF_LABEL='ext-ai-v1';
export const EXTERNAL_AI_UI_TOKEN_LABEL='ext-ai-ui-v1';
export const EXTERNAL_AI_PROOF_WINDOW_MS=60_000;
const MAX_ARGS_BYTES=3000;
type Label='ext-ai-v1'|'ext-ai-ui-v1';

export function externalAiProofMessage(label:Label,service:string,operation:string,issuedAt:number,nonce:string,argsJson:string):string{
  return `${label}\n${service}\n${operation}\n${issuedAt}\n${nonce}\n${argsJson}`;
}
export function externalAiProof(key:Buffer,label:Label,service:string,operation:string,issuedAt:number,nonce:string,argsJson:string):string{
  return createHmac('sha256',key).update(externalAiProofMessage(label,service,operation,issuedAt,nonce,argsJson),'utf8').digest('hex');
}
/**
 * Main's check that THIS server holds the owner key before it sends an owner body on the same connection (a same-user
 * process with the runtime capability could otherwise stand in for the sidecar and read an add-key body). Domain
 * separated from both proof labels: it can never be replayed as a proof.
 */
export const EXTERNAL_AI_PEER_LABEL='ext-ai-peer';
export function externalAiPeerProof(key:Buffer,challenge:string):string{
  return createHmac('sha256',key).update(`${EXTERNAL_AI_PEER_LABEL}\n${challenge}`,'utf8').digest('hex');
}
export class ExternalAiOwnerError extends Error {
  constructor(readonly code:'EXT_AI_OWNER_REQUIRED'|'EXT_AI_OWNER_EXPIRED'|'EXT_AI_OWNER_UNAVAILABLE',message:string=EXTERNAL_AI_MESSAGES[code]){super(message);}
}
const refuse=()=>new ExternalAiOwnerError('EXT_AI_OWNER_REQUIRED');
const BODY_KEYS='argsJson,issuedAt,label,nonce,ownerOperation,proof,service';

export interface ExternalAiVerifiedRequest {label:Label; service:ExternalAiServiceId; operation:ExternalAiOwnerOperation|ExternalAiUiOperation; args:Record<string,unknown>}

export class ExternalAiOwnerProofVerifier {
  private key:Buffer|null;
  private readonly used:Record<Label,Map<string,number>>={'ext-ai-v1':new Map(),'ext-ai-ui-v1':new Map()};
  constructor(key:Buffer|null,private readonly now:()=>number=Date.now){this.key=key&&key.length===32?Buffer.from(key):null;}
  get available(){return this.key!==null;}
  /** Once, from the verified main link (ownerKey.ts). A later key is ignored. */
  setKey(key:Buffer){if(!this.key&&key.length===32)this.key=Buffer.from(key);}
  /** The answer to Main's peer challenge (64 lowercase hex). Without the key: unavailable. */
  peerProof(challenge:unknown):string{
    if(!this.key)throw new ExternalAiOwnerError('EXT_AI_OWNER_UNAVAILABLE');
    if(typeof challenge!=='string'||!/^[0-9a-f]{64}$/.test(challenge))throw refuse();
    return externalAiPeerProof(this.key,challenge);
  }
  /** The operation it proves, or a refusal. A nonce is taken only by a valid proof. */
  verify(body:Record<string,unknown>):ExternalAiVerifiedRequest{
    if(!this.key)throw new ExternalAiOwnerError('EXT_AI_OWNER_UNAVAILABLE');
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!==BODY_KEYS)throw refuse();
    const {label,service,ownerOperation:operation,argsJson,issuedAt,nonce,proof}=body;
    if(label!==EXTERNAL_AI_PROOF_LABEL&&label!==EXTERNAL_AI_UI_TOKEN_LABEL)throw refuse();
    const ops:readonly string[]=label===EXTERNAL_AI_PROOF_LABEL?EXTERNAL_AI_OWNER_OPERATIONS:EXTERNAL_AI_UI_OPERATIONS;
    if(!isExternalAiServiceId(service)||typeof operation!=='string'||!ops.includes(operation)
      ||typeof argsJson!=='string'||Buffer.byteLength(argsJson,'utf8')>MAX_ARGS_BYTES
      ||typeof issuedAt!=='number'||!Number.isSafeInteger(issuedAt)||typeof nonce!=='string'||!/^[0-9a-f]{32}$/.test(nonce)
      ||typeof proof!=='string'||!/^[0-9a-f]{64}$/.test(proof))throw refuse();
    const expected=Buffer.from(externalAiProof(this.key,label,service,operation,issuedAt,nonce,argsJson),'hex');
    if(!timingSafeEqual(expected,Buffer.from(proof,'hex')))throw refuse();
    const now=this.now();
    if(Math.abs(now-issuedAt)>EXTERNAL_AI_PROOF_WINDOW_MS)throw new ExternalAiOwnerError('EXT_AI_OWNER_EXPIRED');
    const used=this.used[label];
    for(const [n,at] of used)if(now-at>2*EXTERNAL_AI_PROOF_WINDOW_MS)used.delete(n);
    if(used.has(nonce))throw refuse();
    let args:unknown;try{args=JSON.parse(argsJson);}catch{throw refuse();}
    if(!args||typeof args!=='object'||Array.isArray(args))throw refuse();
    used.set(nonce,now);
    return {label,service,operation:operation as ExternalAiOwnerOperation|ExternalAiUiOperation,args:args as Record<string,unknown>};
  }
}
