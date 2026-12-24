/** Volatile, credential-free Workroom requests. A request is never an approval or a secret. */
import {parseVaultEntry, type VaultEntry} from './accountVaultContract';
export {parseVaultEntry} from './accountVaultContract';
import {randomBytes} from 'node:crypto';
import {cliAccountLabel} from './cliAccountProtocol';

const ID = /^[A-Za-z0-9_-]{8,160}$/;
const LIFETIME = 10 * 60_000;
const RETENTION = 10 * 60_000;
const MAX_PENDING = 4;
const MAX_RETAINED = 128;

type State = 'pending'|'opening'|'saved'|'cancelled'|'expired'|'failed'|'unknown';
export type VaultExports = {apple:'file-ready'|'off'|'unknown';google:'file-ready'|'off'|'unknown'};
export type VaultEntryRequest = {requestId:string; sessionId:string; targetId:string; entry:VaultEntry; accountLabel?:string; exports?:VaultExports; state:State; expiresAt:number};

/**
 * The UI claims an entry before opening the native secure dialog. A lost or late native result is unknown, never
 * replayed. A card must not report a late native save as cancelled: that requires native cancellation before save.
 * This class is not an authentication or permission boundary; the caller must enforce those separately.
 */
export class AccountVaultHost {
  private readonly requests = new Map<string,VaultEntryRequest>();
  constructor(private readonly clock:()=>number=Date.now, private readonly id:()=>string=()=>randomBytes(32).toString('hex')) {}
  private sweep(now:number) {
    for (const [id,r] of this.requests) {
      if (r.state==='pending' && now>=r.expiresAt) r.state='expired';
      if (r.state==='opening' && now>=r.expiresAt) r.state='unknown';
      if (now>=r.expiresAt+RETENTION && r.state!=='opening') this.requests.delete(id);
    }
  }
  private copy(r:VaultEntryRequest):VaultEntryRequest {return {...r,entry:{...r.entry},...(r.exports?{exports:{...r.exports}}:{})};}
  create(sessionId:string,targetId:string,input:unknown):VaultEntryRequest {
    if (!ID.test(sessionId)||!ID.test(targetId)) throw new Error('Invalid Workroom binding.');
    const entry=parseVaultEntry(input), now=this.clock(); this.sweep(now);
    if ([...this.requests.values()].some(r=>r.sessionId===sessionId && (r.state==='pending'||r.state==='opening')))
      throw new Error('A request is already pending for this Workroom.');
    if ([...this.requests.values()].filter(r=>r.state==='pending'||r.state==='opening').length>=MAX_PENDING || this.requests.size>=MAX_RETAINED)
      throw new Error('Too many vault requests.');
    const requestId=this.id();
    if (!/^[a-f0-9]{64}$/.test(requestId)||this.requests.has(requestId)) throw new Error('Vault request ID unavailable.');
    const r:VaultEntryRequest={requestId,sessionId,targetId,entry,state:'pending',expiresAt:now+LIFETIME};
    this.requests.set(requestId,r);return this.copy(r);
  }
  createEntry(sessionId:string,targetId:string,entry:VaultEntry,accountLabel?:string):VaultEntryRequest {
    // Do not trust even an in-process caller to supply its own slot.
    const input = entry.kind==='site' ? {kind:'site',origin:entry.origin}
      : entry.kind==='agent' ? {kind:'agent',origin:entry.origin,agent:entry.agent,accountId:entry.accountId}
      : {kind:'mail',origin:entry.origin,mailAddress:entry.slot.startsWith('mail:')?entry.slot.slice(5):''};
    if (accountLabel!==undefined && (entry.kind!=='agent'||!cliAccountLabel(accountLabel))) throw new Error('Invalid account label.');
    const result=this.create(sessionId,targetId,input);
    if (accountLabel!==undefined) this.requests.get(result.requestId)!.accountLabel=accountLabel;
    return this.copy(this.requests.get(result.requestId)!);
  }
  status(requestId:string,sessionId:string,targetId:string):VaultEntryRequest|null {
    this.sweep(this.clock());const r=this.requests.get(requestId);
    return r && r.sessionId===sessionId && r.targetId===targetId ? this.copy(r) : null;
  }
  pending(sessionId:string,targetId:string):VaultEntryRequest|null {
    this.sweep(this.clock());
    const r=[...this.requests.values()].find(item=>item.sessionId===sessionId&&item.targetId===targetId&&item.state==='pending');
    return r ? this.copy(r) : null;
  }
  claim(requestId:string,sessionId:string,targetId:string):VaultEntryRequest|null {
    const r=this.status(requestId,sessionId,targetId);
    if (!r || r.state!=='pending') return null;
    this.requests.get(requestId)!.state='opening';return {...r,state:'opening'};
  }
  /**
   * The native side refused before any Mac window opened (another keychain window still open, the app window not in
   * front): nothing was entered or saved, so the request waits for the person again instead of ending as unknown.
   * Only for those named refusals — a lost or late native result stays unknown and is never reopened.
   */
  release(requestId:string,sessionId:string,targetId:string):boolean {
    const r=this.status(requestId,sessionId,targetId);
    if (!r || r.state!=='opening') return false;
    this.requests.get(requestId)!.state='pending';return true;
  }
  cancel(requestId:string,sessionId:string,targetId:string):boolean {
    const r=this.status(requestId,sessionId,targetId);
    if (!r || r.state!=='pending') return false;
    this.requests.get(requestId)!.state='cancelled';return true;
  }
  finish(requestId:string,sessionId:string,targetId:string,result:'saved'|'cancelled'|'failed'|'unknown',exports?:VaultExports):VaultEntryRequest|null {
    const r=this.status(requestId,sessionId,targetId);
    if (!r || r.state!=='opening' || !['saved','cancelled','failed','unknown'].includes(result)) return null;
    if (result==='saved' && !exports || exports && (result!=='saved'||!['file-ready','off','unknown'].includes(exports.apple)||!['file-ready','off','unknown'].includes(exports.google))) return null;
    const stored=this.requests.get(requestId)!;stored.state=result;if(exports)stored.exports={...exports};return this.copy(stored);
  }
}
