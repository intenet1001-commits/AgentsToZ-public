import {Database} from 'bun:sqlite';
import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto';
import {chmodSync,existsSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {promptGuideDirectory} from './promptGuideKeyProvider';
import {CommunityRelayClient,type CommunityRelaySocketFactory,type CommunityRelayRecord} from './communityRelayClient';
import {communityBase64,communityBytes,communityObject,type CommunityAccessEnvelope,type CommunityRelayTicket} from './communityAccessClient';
import {CommunityComponentError,communityComponentHandshakeBytes,verifyCommunityComponentPeerProof,type CommunityComponentAuthorization,
  type CommunityComponentContext,type CommunityComponentHandshake,type CommunityComponentPurpose} from './communityComponentIdentity';
import {communityFailureVariant,communityStageFailureCode,type CommunityControlStage,type CommunityControlTextVariant} from './communityControlFailure';
import {COMMUNITY_DIRECT_FRAME_BYTES,COMMUNITY_DIRECT_TOKEN_MS,communityDirectAdmitMac,communityDirectAdmitValid,directHex,isDirectHex,parseCommunityDirectOffer,
  tailnetRemoteIpv4,COMMUNITY_DIRECT_TIMING,type CommunityDirectHandlers,type CommunityDirectInbound,type CommunityDirectNetwork,type CommunityDirectOffer,type CommunityDirectSocket} from './communityDirectRoute';

export interface AuthenticatedCommunityIdentity {
  context():Promise<CommunityComponentContext>;
  relayOrigin():Promise<string>;
  currentAuthorization(purpose:CommunityComponentPurpose):Promise<CommunityComponentAuthorization>;
  directory(purpose:CommunityComponentPurpose):Promise<CommunityComponentAuthorization[]>;
  verifyAuthorization(envelope:CommunityAccessEnvelope,deviceId?:string):Promise<CommunityComponentAuthorization>;
  ticket(purpose:CommunityComponentPurpose,connectionId:string,role:'host'|'client'):Promise<CommunityRelayTicket>;
  signRelayProof(purpose:CommunityComponentPurpose,ticket:CommunityRelayTicket,challenge:string):Promise<Uint8Array>;
  signHandshake(purpose:CommunityComponentPurpose,role:'sender'|'receiver',transcript:CommunityComponentHandshake,
    own:CommunityComponentAuthorization,peer:CommunityComponentAuthorization):Promise<Uint8Array>;
}
export interface AuthenticatedCommunityMembership {
  profileId:string;deviceId:string;sourceEndpointId:string;localEndpointIds:readonly string[];
  members:readonly {endpointId:string;deviceId:string;name:string}[];
}
export type CommunityControlOperation='control-send'|'control-result'|'control-inbox'|'control-respond';
export interface AgentDialogueControlTransport {
  bindMembership(read:()=>Promise<AuthenticatedCommunityMembership|null>):void;
  authorizedOpsPeers?(profileId:string,deviceId:string,candidateDeviceIds:readonly string[]):Promise<ReadonlySet<string>>;
  rpc(operation:CommunityControlOperation,profileId:string,deviceId:string,secret:string,args:Record<string,unknown>,
    purpose?:CommunityComponentPurpose):Promise<Record<string,any>>;
}
export class AuthenticatedCommunityError extends Error {
  /**
   * `native`: CommunityComponentError.native for the log: Control's own refusal behind COMMUNITY_COMPONENT_REFUSED, or the failed registration check behind COMMUNITY_COMPONENT_CONTEXT_INVALID.
   * `variant`: the narrower wording under the same code (communityControlFailureText), e.g. `not-connected`.
   */
  constructor(readonly code:string,readonly outcome:'not-run'|'unknown'='not-run',readonly native?:string,readonly variant?:CommunityControlTextVariant) {super(code);this.name='AuthenticatedCommunityError';}
}
function fail(code:string,outcome:'not-run'|'unknown'='not-run'):never{throw new AuthenticatedCommunityError(code,outcome);}
/** Name the gate that refused a pre-send stage; these all run before `control-send` writes its row, so nothing was sent. */
const tagged=(stage:CommunityControlStage)=>(error:unknown):never=>{
  throw error instanceof AuthenticatedCommunityError?error:new AuthenticatedCommunityError(communityStageFailureCode(stage,error),'not-run',
    error instanceof CommunityComponentError?error.native:undefined,communityFailureVariant(error));
};
const utf8=new TextEncoder(),decode=new TextDecoder('utf-8',{fatal:true});
const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const uid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const exact=(v:unknown,keys:readonly string[])=>communityObject(v,keys);
const buffer=(bytes:Uint8Array)=>new Uint8Array(bytes).buffer;
type Purpose=CommunityComponentPurpose;
export interface CommunityControlRow {
  id:string;profile:string;device:string;direction:'in'|'out';sourceEndpoint:string;targetEndpoint:string;
  fromDevice:string;toDevice:string;purpose:Purpose;digest:string;createdAt:number;state:'prepared'|'pending'|'taken'|'done'|'unknown'|'unreached';
  request:Record<string,unknown>|null;response:Record<string,unknown>|null;consumed?:boolean;
  peerPolicy:string;ownPolicy:string;ackPending?:boolean;receiptExpired?:boolean;
  /** `unreached` only: the code that kept the channel from opening (`COMMUNITY_PEER_OFFLINE`, `COMMUNITY_HANDSHAKE_TIMEOUT`…). */
  unreachedCode?:string;
}
type Row=CommunityControlRow;
const REQUEST_WINDOW_MS=30_000;
const INBOX_BATCH=16;
/**
 * Rows still holding work count per direction: this Mac's own unanswered sends can never take the room it needs to receive
 * another Mac's request. On 2026-11-08 1호 held 512 `out` rows its peers never answered (503 `unknown`, sent over a night when
 * the other Macs were not reachable), so every request 3호 sent it was dropped on arrival and timed out — receiving
 * shared the one budget.
 */
const FULL_ROWS=512,FULL_BYTES=16*1024*1024,TOMBSTONE_ROWS=4096,TOMBSTONE_BYTES=4*1024*1024;
/**
 * A full direction makes room only from rows nobody can still use, oldest first, never by compaction alone:
 * - `out` with no answer (`prepared`, `unknown`, `pending`) after an hour. Every reader of a late answer has stopped by then
 *   (computer use keeps one ten minutes, the database mailbox drops its rows after ten); dropping the row only means a
 *   very late answer is not collected. It cannot replay anything: an ID older than `retiredBefore` is refused both ways.
 * - `in` that is `done` (its answer kept for a sender that never came back for it) after a day.
 * Work that may still be running (`in` `pending`/`taken`) and answers not yet read here (`out` `done`) are never dropped.
 */
export const COMMUNITY_CONTROL_UNANSWERED_KEEP_MS=60*60_000,COMMUNITY_CONTROL_UNCOLLECTED_KEEP_MS=24*60*60_000;
const ROOM_BATCH=32;
/** UUIDv7 binds the non-replayable admission timestamp to the original opaque control ID. */
export function communityControlId(at:number):string {
  if(!Number.isSafeInteger(at)||at<0||at>0xffffffffffff)fail('COMMUNITY_CONTROL_CLOCK_INVALID');
  const bytes=randomBytes(16);bytes.writeUIntBE(at,0,6);bytes[6]=(bytes[6]!&15)|0x70;bytes[8]=(bytes[8]!&63)|0x80;
  const hex=bytes.toString('hex');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
export function communityControlIdTime(id:unknown):number|null {
  if(!uid(id)||id[14]!=='7'||!/[89ab]/.test(id[19]!))return null;
  return Number.parseInt(id.slice(0,8)+id.slice(9,13),16);
}
/** Local encrypted receipt ledger. Its key derives from the existing dialogue store key, never a transport identity key. */
export class CommunityControlLedger {
  private db:Database;
  constructor(root:string,readonly profile:string,readonly device:string,private readonly key:Buffer,private readonly now=Date.now) {
    const file=join(promptGuideDirectory(root,true)!,`community-control-${hash(profile+'\0'+device).slice(0,24)}.sqlite`);
    if(existsSync(file)){const st=lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)fail('COMMUNITY_CONTROL_STORE_UNSAFE');}
    this.db=new Database(file,{create:true,strict:true});if(process.platform!=='win32')chmodSync(file,0o600);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS control_rows(id TEXT PRIMARY KEY,state TEXT NOT NULL,direction TEXT NOT NULL,created_at INTEGER NOT NULL,body BLOB NOT NULL);');
    this.db.exec('CREATE TABLE IF NOT EXISTS control_metadata(verifier TEXT NOT NULL)');
    const metas=this.db.query('SELECT verifier FROM control_metadata LIMIT 2').all() as {verifier:string}[],verifier=hash(Buffer.concat([Buffer.from('agentstoz.community-control.store/v1\0'),key]));
    if(metas.length>1||metas[0]&&metas[0].verifier!==verifier||!metas.length&&(this.db.query('SELECT count(*) n FROM control_rows').get() as {n:number}).n>0){this.db.close();fail('COMMUNITY_CONTROL_STORE_KEY_MISMATCH','unknown');}
    if(!metas.length)this.db.query('INSERT INTO control_metadata(verifier) VALUES(?)').run(verifier);
    const columns=new Set((this.db.query('PRAGMA table_info(control_rows)').all() as {name:string}[]).map(c=>c.name));
    for(const name of ['body_bytes','compact','ack_pending','ack_scan'])if(!columns.has(name))this.db.exec(`ALTER TABLE control_rows ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
    this.db.exec('UPDATE control_rows SET body_bytes=length(body) WHERE body_bytes=0');
    const metaColumns=new Set((this.db.query('PRAGMA table_info(control_metadata)').all() as {name:string}[]).map(c=>c.name));
    if(!metaColumns.has('retired_before'))this.db.exec('ALTER TABLE control_metadata ADD COLUMN retired_before INTEGER NOT NULL DEFAULT 0');
  }
  get(id:string):Row|undefined {
    const row=this.db.query('SELECT body FROM control_rows WHERE id=?').get(id) as {body:Uint8Array}|null;if(!row)return undefined;
    try {const bytes=Buffer.from(row.body),cipher=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12));cipher.setAAD(Buffer.from(id));cipher.setAuthTag(bytes.subarray(12,28));
      const clear=Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]);try{return JSON.parse(clear.toString('utf8'));}finally{clear.fill(0);}}
    catch{return fail('COMMUNITY_CONTROL_STORE_UNAVAILABLE','unknown');}
  }
  get retiredBefore():number {return (this.db.query('SELECT retired_before n FROM control_metadata').get() as {n:number}).n;}
  compact():void {
    const cutoff=Math.max(this.retiredBefore,this.now()-REQUEST_WINDOW_MS);
    this.db.transaction(()=>{
      // The durable high-water mark prevents a wall-clock rollback from reopening retired IDs.
      this.db.query('UPDATE control_metadata SET retired_before=?').run(cutoff);
      this.db.query("DELETE FROM control_rows WHERE compact=1 AND created_at<? AND (direction='in' OR ack_pending=0)").run(cutoff);
    })();
  }
  put(row:Row):void {
    let dropped=0;
    this.db.transaction(()=>{
      this.compact();
      const compact=(row.state==='done'||row.state==='unreached')&&row.consumed===true&&row.request===null&&row.response===null&&communityControlIdTime(row.id)===row.createdAt;
      if(compact&&row.createdAt<this.retiredBefore&&(row.direction==='in'||!row.ackPending)){
        this.db.query('DELETE FROM control_rows WHERE id=?').run(row.id);return;
      }
      const clear=Buffer.from(JSON.stringify(row));
      try {
        const bytes=clear.length+28;if(bytes>300_000)fail('COMMUNITY_CONTROL_ROW_TOO_LARGE');
        const used=()=>(compact?this.db.query('SELECT count(*) n,COALESCE(sum(body_bytes),0) bytes FROM control_rows WHERE compact=1 AND id<>?').get(row.id)
          :this.db.query('SELECT count(*) n,COALESCE(sum(body_bytes),0) bytes FROM control_rows WHERE compact=0 AND direction=? AND id<>?').get(row.direction,row.id)) as {n:number;bytes:number};
        const over=(total:{n:number;bytes:number})=>total.n+1>(compact?TOMBSTONE_ROWS:FULL_ROWS)||total.bytes+bytes>(compact?TOMBSTONE_BYTES:FULL_BYTES);
        if(over(used())){
          dropped=compact?0:this.makeRoom(row.direction,row.id);
          if(dropped===0||over(used()))fail('COMMUNITY_CONTROL_STORE_FULL');
        }
        const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,nonce);cipher.setAAD(Buffer.from(row.id));
        const encrypted=Buffer.concat([cipher.update(clear),cipher.final()]);
        this.db.query('INSERT INTO control_rows(id,state,direction,created_at,body,body_bytes,compact,ack_pending) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,body=excluded.body,body_bytes=excluded.body_bytes,compact=excluded.compact,ack_pending=excluded.ack_pending')
          .run(row.id,row.state,row.direction,row.createdAt,Buffer.concat([nonce,cipher.getAuthTag(),encrypted]),bytes,compact?1:0,row.ackPending?1:0);
      }finally{clear.fill(0);}
    })();
    // Rare (a direction full of rows older than an hour or a day) and said once per batch; no IDs or contents.
    if(dropped)console.warn(`[CommunityControl] ${new Date(this.now()).toISOString()} store-room ${row.direction} dropped ${dropped} stale rows`);
  }
  /** Rows dropped to admit one more in this direction (see COMMUNITY_CONTROL_UNANSWERED_KEEP_MS). Runs inside `put`'s transaction. */
  private makeRoom(direction:'in'|'out',except:string):number{
    const now=this.now();
    const ids=(direction==='out'
      ?this.db.query("SELECT id FROM control_rows WHERE compact=0 AND direction='out' AND state IN ('prepared','unknown','pending') AND created_at<? AND id<>? ORDER BY created_at,id LIMIT ?")
        .all(now-COMMUNITY_CONTROL_UNANSWERED_KEEP_MS,except,ROOM_BATCH)
      :this.db.query("SELECT id FROM control_rows WHERE compact=0 AND direction='in' AND state='done' AND created_at<? AND id<>? ORDER BY created_at,id LIMIT ?")
        .all(now-COMMUNITY_CONTROL_UNCOLLECTED_KEEP_MS,except,ROOM_BATCH)) as {id:string}[];
    for(const {id} of ids)this.db.query('DELETE FROM control_rows WHERE id=?').run(id);
    return ids.length;
  }
  pendingConsumption():Row[]{return this.db.transaction(()=>{
    // Rotate a bounded batch even when an offline peer retains the oldest acknowledgement.
    const ids=this.db.query("SELECT id FROM control_rows WHERE compact=1 AND direction='out' AND ack_pending=1 ORDER BY ack_scan,created_at,id LIMIT 16").all() as {id:string}[];
    const next=(this.db.query('SELECT COALESCE(max(ack_scan),0)+1 n FROM control_rows').get() as {n:number}).n;
    for(const {id}of ids)this.db.query('UPDATE control_rows SET ack_scan=? WHERE id=?').run(next,id);
    return ids.map(r=>this.get(r.id)!);
  })();}
  *pending(purpose:Purpose):IterableIterator<Row>{
    // Keep the purpose encrypted. Scan the bounded inbox and let the caller cap the eligible batch, so
    // another purpose or an invalid endpoint cannot occupy all of this purpose's delivery slots.
    const ids=this.db.query("SELECT id FROM control_rows WHERE direction='in' AND state='pending' ORDER BY created_at,id LIMIT ?").all(FULL_ROWS) as {id:string}[];
    for(const {id} of ids){
      const row=this.get(id);
      if(row?.state==='pending'&&row.purpose===purpose)yield row;
    }
  }
  claim(id:string):Row|undefined {
    return this.db.transaction(()=>{
      const row=this.get(id);
      if(!row||row.state!=='pending')return undefined;
      if(row.createdAt<Math.max(this.retiredBefore,this.now()-REQUEST_WINDOW_MS)){
        row.state='done';
        row.request=null;
        row.response={ok:false,error:'요청 대기 시간이 지나 실행하지 않았습니다.'};
        this.put(row);
        return undefined;
      }
      row.state='taken';
      this.put(row);
      return row;
    })();
  }
  close(){this.db.close();this.key.fill(0);}
}

interface CryptoKeys {send:CryptoKey;receive:CryptoKey;senderConfirm:CryptoKey;receiverConfirm:CryptoKey;digest:Uint8Array}
async function agreement(privateKey:CryptoKey,peer:string,transcript:CommunityComponentHandshake,side:'sender'|'receiver'):Promise<CryptoKeys>{
  const publicKey=await crypto.subtle.importKey('raw',buffer(communityBytes(peer,65)),{name:'ECDH',namedCurve:'P-256'},false,[]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:publicKey},privateKey,256));
  try {
    const material=await crypto.subtle.importKey('raw',buffer(shared),'HKDF',false,['deriveKey']);
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',buffer(communityComponentHandshakeBytes(transcript,'sender'))));
    const derive=async(label:string,algorithm:AesKeyGenParams|HmacKeyGenParams,usages:KeyUsage[])=>crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:buffer(digest),
      info:buffer(utf8.encode('agentstoz.community-control/channel/v1\0'+transcript.purpose+'\0'+label))},material,algorithm,false,usages);
    const a=await derive('sender-to-receiver',{name:'AES-GCM',length:256},[side==='sender'?'encrypt':'decrypt']);
    const b=await derive('receiver-to-sender',{name:'AES-GCM',length:256},[side==='receiver'?'encrypt':'decrypt']);
    return {send:side==='sender'?a:b,receive:side==='sender'?b:a,digest,
      senderConfirm:await derive('sender-confirm',{name:'HMAC',hash:'SHA-256',length:256},['sign','verify']),
      receiverConfirm:await derive('receiver-confirm',{name:'HMAC',hash:'SHA-256',length:256},['sign','verify'])};
  }finally{shared.fill(0);}
}
const freshKey=async()=>{const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
  return {key:pair.privateKey,publicKey:communityBase64(new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey)))};};
async function confirmation(keys:CryptoKeys,role:'sender'|'receiver',proof:string):Promise<string>{
  return communityBase64(new Uint8Array(await crypto.subtle.sign('HMAC',role==='sender'?keys.senderConfirm:keys.receiverConfirm,
    buffer(utf8.encode(role+'\0'+communityBase64(keys.digest)+'\0'+proof)))));
}
async function verifyConfirmation(keys:CryptoKeys,role:'sender'|'receiver',proof:string,value:unknown):Promise<boolean>{
  try{return await crypto.subtle.verify('HMAC',role==='sender'?keys.senderConfirm:keys.receiverConfirm,buffer(communityBytes(value,32)),
    buffer(utf8.encode(role+'\0'+communityBase64(keys.digest)+'\0'+proof)));}catch{return false;}
}
function nonce(sequence:number,direction:'sender'|'receiver'):Uint8Array {
  const bytes=new Uint8Array(12);bytes.set(utf8.encode(direction==='sender'?'a2b\0':'b2a\0'));
  const view=new DataView(bytes.buffer);view.setUint32(4,Math.floor(sequence/0x100000000));view.setUint32(8,sequence%0x100000000);return bytes;
}
/**
 * One admitted direct (Tailscale) socket. `id` is this side's connection ID and `remote` the peer's: they stand where the
 * relay's connection IDs stand in the handshake transcript (`instance`, `receiverBootId`) and in `record.fromConnection`.
 * `peerDevice`/`peerAgent`/`peerPolicy` come from the sealed offer that admitted it, never from the socket itself.
 */
interface DirectConn {id:string;remote:string;peerDevice:string;peerAgent:string;peerPolicy:string;purpose:Purpose;role:'host'|'client';
  socket:CommunityDirectSocket;open:boolean;boot:string;
  /** Client side: this Mac's own certificate when it was admitted — the receiver bound the socket to it, so a changed one dials anew. */
  ownPolicy?:string;address?:string;port?:number;
  /** performance.now() of the last frame received (any) and of the last data frame either way; see CommunityDirectTiming. */
  lastIn:number;lastData:number;beat?:ReturnType<typeof setInterval>}
/** The carrier a channel was opened on. A channel only ever sends and accepts records on its own route. */
type Route={kind:'relay'}|{kind:'direct';conn:DirectConn};
const RELAY:Route={kind:'relay'};
const sameRoute=(a:Route,b:Route)=>a.kind===b.kind&&(a.kind==='relay'||a.conn===(b as {conn:DirectConn}).conn);
interface DirectOfferRow extends CommunityDirectOffer {peerDevice:string;peerAgent:string;peerPolicy:string;purpose:Purpose}
interface DirectToken {token:Buffer;key:string;boot:string;peerDevice:string;peerAgent:string;peerPolicy:string;purpose:Purpose;expiresAt:number;issuedAt:number}
/** Direct is tried first only when an offer is fresh; a failed attempt costs at most these before the relay takes over. */
const DIRECT_DIAL_MS=1500,DIRECT_ADMIT_MS=2500,DIRECT_HANDSHAKE_MS=4000,DIRECT_BACKOFF_MS=30_000,DIRECT_BACKOFF_MAX_MS=10*60_000;
const DIRECT_ADDRESS_CHECK_MS=30_000,DIRECT_INBOUND_MAX=32,DIRECT_TOKENS_MAX=64,DIRECT_OFFERS_MAX=64;
/** Sockets that have not answered their challenge yet: their own budget, and a few per tailnet source (WireGuard authenticates the source per node). */
const DIRECT_PENDING_MAX=16,DIRECT_PENDING_PER_SOURCE=4;
/**
 * Told the moment a new request from another Mac is in this Mac's ledger (Tailscale design C5): the control poller runs
 * now instead of at its next period. No content: the ID, the purpose and the route it came by. `sentAgoMs` is this Mac's
 * clock minus the sender's `createdAt`, so it carries the two clocks' difference.
 */
export interface CommunityInboundNote {controlId:string;purpose:CommunityComponentPurpose;route:'relay'|'direct';sentAgoMs:number}

export interface CommunityDirectRouteStatus {
  version:1;
  /** `unavailable`: this build has no direct network; `no-tailnet`: no single tailnet IPv4 on this device right now. */
  listener:'unavailable'|'off'|'no-tailnet'|'listening'|'failed';listenerCode?:string;listenerCheckedAt:number|null;
  peers:{purpose:Purpose;agentDeviceId:string;
    /** The route the last channel this Mac opened to that device became ready on. */
    lastOut:{route:'direct'|'relay';at:number}|null;
    /** The route that device's last channel to this Mac became ready on. */
    lastIn:{route:'direct'|'relay';at:number}|null;
    /** `offered`: a fresh sealed offer or an open admitted socket is held; `backoff`: the last direct attempt failed before the channel was ready. */
    direct:'offered'|'backoff'|'none';directFailure:{code:string;at:number}|null}[];
}
interface Channel {
  side:'sender'|'receiver';purpose:Purpose;peer:CommunityComponentAuthorization;own:CommunityComponentAuthorization;role:'host'|'client';
  remoteConnection:string;session:string;transcript:CommunityComponentHandshake;keys:CryptoKeys;ready:boolean;sendSeq:number;receiveSeq:number;
  resolve?:()=>void;reject?:(error:Error)=>void;timeout?:ReturnType<typeof setTimeout>;
  tail?:Promise<void>;route:Route;
}
interface Opening {peer:CommunityComponentAuthorization;own:CommunityComponentAuthorization;key:CryptoKey;publicKey:string;nonce:string;instance:string;
  purpose:Purpose;answered?:boolean;resolve:(channel:Channel)=>void;reject:(error:Error)=>void;timeout:ReturnType<typeof setTimeout>;route:Route}
interface Link {client:CommunityRelayClient;connection:string;ticket?:CommunityRelayTicket;nextWrite:number}
interface LinkAttempt {promise:Promise<Link>;reject:(error:AuthenticatedCommunityError)=>void;client?:CommunityRelayClient}
interface Part {total:number;count:number;next:number;bytes:Uint8Array[];length:number;until:number}

/** Outbound-only Cloudflare transport. Execution still runs exclusively through AgentDialogueHost's existing dispatcher. */
export class AuthenticatedCommunityTransport implements AgentDialogueControlTransport {
  private membership:()=>Promise<AuthenticatedCommunityMembership|null>=async()=>null;
  private ledger?:CommunityControlLedger;private ledgerScope='';private storageIdentity?:{profile:string;device:string};
  private links=new Map<string,LinkAttempt>();private channels=new Map<string,Channel>();private openings=new Map<string,Opening>();
  private parts=new Map<string,Part>();private queued=new Map<string,number>();private inboundTails=new Map<string,Promise<void>>();
  private pendingOpen=new Map<string,Promise<Channel>>();private helloSeen=new Map<string,number>();private closed=false;private generation=0;
  private responseDeliveries=new Set<string>();
  private ownCache=new Map<Purpose,{value:CommunityComponentAuthorization;until:number}>();
  private directoryCache=new Map<Purpose,{value:CommunityComponentAuthorization[];until:number}>();
  // Direct route. Receiving side: one listener on the tailnet IPv4, tokens it sealed to peers, admitted sockets.
  // Sending side: offers peers sealed to this Mac, a backoff per peer after a direct attempt that never became ready.
  private directListener?:{address:string;port:number;boot:string;close():void};private directListening?:Promise<void>;
  private directState:{state:'off'|'no-tailnet'|'listening'|'failed';code?:string}={state:'off'};private directCheckedAt=0;
  private directTokens=new Map<string,DirectToken>();private directConns=new Set<DirectConn>();private directPending=0;
  private directPendingBySource=new Map<string,number>();private directDialAborts=new Set<(error:Error)=>void>();
  private directOffers=new Map<string,DirectOfferRow>();private directDials=new Map<string,Promise<DirectConn>>();
  private directBackoff=new Map<string,{until:number;failures:number;boot:string;address:string;port:number;code:string;at:number}>();
  private routeNotes=new Map<string,{route:'direct'|'relay';at:number}>();
  /**
   * `direct` is optional: without it (tests, a build without a tailnet route) this is exactly the relay-only transport.
   * The relay link stays up either way — it carries every offer and is the route whenever direct is not ready.
   */
  constructor(private readonly root:string,private readonly identity:AuthenticatedCommunityIdentity,private readonly sockets:CommunityRelaySocketFactory,
    private readonly teamsReady=false,private readonly now=Date.now,private readonly directNetwork?:CommunityDirectNetwork){}
  bindMembership(read:()=>Promise<AuthenticatedCommunityMembership|null>){this.membership=read;}
  private inboundListener?:(note:CommunityInboundNote)=>void;
  /** One listener; a throw from it never reaches the channel. Duplicates of a stored request are not new arrivals. */
  onInbound(listener:(note:CommunityInboundNote)=>void){this.inboundListener=listener;}
  private prune(){
    const now=this.now();this.ledger?.compact();for(const [key,part]of this.parts)if(part.until<=now)this.parts.delete(key);
    for(const [key,ch]of this.channels)if(!ch.own.isCurrent(now)||!ch.peer.isCurrent(now)){clearTimeout(ch.timeout);this.channels.delete(key);}
    for(const [key,until]of this.helloSeen)if(until<=now)this.helloSeen.delete(key);
    for(const [key,at]of this.receiptReadAt)if(at<now-60_000)this.receiptReadAt.delete(key);
    for(const [id,t]of this.directTokens)if(t.expiresAt<=now)this.directTokens.delete(id);
    for(const [key,o]of this.directOffers)if(o.expiresAt<=now)this.directOffers.delete(key);
    for(const [key,b]of this.directBackoff)if(b.until<=now-60*60_000)this.directBackoff.delete(key);
  }
  private store(profile:string,device:string,secret:string):CommunityControlLedger {
    const scope=hash(profile+'\0'+device+'\0'+secret);
    if(this.ledger&&this.ledgerScope!==scope)fail('COMMUNITY_CONTROL_IDENTITY_CHANGED','unknown');
    if(!this.ledger){this.ledger=new CommunityControlLedger(this.root,profile,device,createHash('sha256').update('agentstoz.community-control.store/v1\0'+profile+'\0'+device+'\0'+secret).digest(),this.now);this.ledgerScope=scope;}
    this.storageIdentity={profile,device};return this.ledger;
  }
  private async self(profile:string,device:string,purpose:Purpose){
    if(purpose==='teams'&&!this.teamsReady)fail('COMMUNITY_TEAMS_ROUTE_UNAVAILABLE');
    const context=await this.identity.context().catch(tagged('identity'));if(context.profileId!==profile||context.agentDeviceId!==device)fail('COMMUNITY_COMPONENT_IDENTITY_MISMATCH');
    const own=await this.authorization(purpose).catch(tagged('authorization'));if(!own.permits(purpose,this.now())||own.body.deviceId!==context.deviceId||own.body.agentDeviceId!==device)fail('COMMUNITY_COMPONENT_NOT_AUTHORIZED');return own;
  }
  private async authorization(purpose:Purpose):Promise<CommunityComponentAuthorization>{
    // Native local-off/identity is checked even while a short issuer lease is reused. No native key is cached here.
    await this.identity.context();const cached=this.ownCache.get(purpose);
    if(cached&&cached.until>this.now()&&cached.value.permits(purpose,this.now()))return cached.value;
    const value=await this.identity.currentAuthorization(purpose);this.ownCache.set(purpose,{value,until:Math.min(this.now()+5000,value.body.expiresAt)});return value;
  }
  async authorizedOpsPeers(profileId:string,deviceId:string,candidateDeviceIds:readonly string[]):Promise<ReadonlySet<string>>{
    await this.self(profileId,deviceId,'agent');
    const ready=new Set<string>();
    for(const candidate of candidateDeviceIds){
      try{await this.peer(candidate,'agent');ready.add(candidate);}
      catch(error){
        if(!(error instanceof AuthenticatedCommunityError)||error.code!=='COMMUNITY_COMPONENT_PEER_UNAVAILABLE')throw error;
      }
    }
    return ready;
  }
  private async peer(portalID:string,purpose:Purpose):Promise<CommunityComponentAuthorization>{
    let cached=this.directoryCache.get(purpose);if(!cached||cached.until<=this.now()){
      const value=await this.identity.directory(purpose).catch(tagged('directory'));cached={value,until:Math.min(this.now()+5000,...value.map(a=>a.body.expiresAt))};this.directoryCache.set(purpose,cached);
    }
    const peers=cached.value.filter(a=>a.body.agentDeviceId===portalID&&a.permits(purpose,this.now()));
    if(peers.length!==1)fail('COMMUNITY_COMPONENT_PEER_UNAVAILABLE');return peers[0]!;
  }
  private async link(purpose:Purpose,role:'host'|'client'):Promise<Link>{
    if(this.closed)fail('COMMUNITY_CONNECTION_ENDED');
    const key=purpose+':'+role,prior=this.links.get(key);if(prior)return prior.promise;
    const {promise,resolve,reject}=Promise.withResolvers<Link>();
    const attempt:LinkAttempt={promise,reject};
    this.links.set(key,attempt);
    void (async()=>{
      const c=await this.identity.context().catch(tagged('identity'));
      if(this.closed)fail('COMMUNITY_CONNECTION_ENDED');
      const origin=await this.identity.relayOrigin().catch(tagged('identity'));
      if(this.closed)fail('COMMUNITY_CONNECTION_ENDED');
      let link:Link;
      const client=new CommunityRelayClient(origin,{communityId:c.communityId,enrollmentId:c.enrollmentId,deviceId:c.deviceId,purpose,role,sessionId:null},
        {publicKey:c.publicKey,signRelayProof:input=>this.identity.signRelayProof(purpose,link.ticket!,input.challenge)},
        async connection=>{const ticket=await this.identity.ticket(purpose,connection,role);link.connection=connection;link.ticket=ticket;return ticket;},this.sockets,
        record=>this.enqueueInbound(purpose,role,record,RELAY),()=>{
          if(this.links.get(key)!==attempt)return;
          this.links.delete(key);
          // Only the relay's own channels end with the relay link; a ready direct channel keeps its socket.
          for(const [session,ch]of this.channels)if(ch.route.kind==='relay'&&ch.purpose===purpose&&ch.role===role){ch.reject?.(new AuthenticatedCommunityError('COMMUNITY_CONNECTION_ENDED','unknown'));this.channels.delete(session);}},
        this.now,peer=>{for(const [session,ch]of this.channels)if(ch.route.kind==='relay'&&ch.purpose===purpose&&ch.role===role&&ch.peer.body.deviceId===peer.from&&ch.remoteConnection===peer.fromConnection)this.channels.delete(session);});
      attempt.client=client;
      link={client,connection:'',nextWrite:performance.now()};
      await client.connect().catch(error=>{
        if(this.closed)fail('COMMUNITY_CONNECTION_ENDED');
        return tagged('relay')(error);
      });
      return link;
    })().then(resolve,error=>{
      if(this.links.get(key)===attempt)this.links.delete(key);
      reject(error);
    });
    return promise;
  }
  /** The same part framing on both carriers, so `receive` reassembles either. */
  private static *parts(message:unknown):Generator<string>{
    const bytes=utf8.encode(JSON.stringify(message));if(bytes.length>400_000)fail('COMMUNITY_CONTROL_FRAME_TOO_LARGE');
    const group=randomUUID(),count=Math.ceil(bytes.length/16_000);
    for(let i=0;i<count;++i)yield communityBase64(utf8.encode(JSON.stringify({v:1,group,index:i,count,total:bytes.length,part:communityBase64(bytes.subarray(i*16_000,(i+1)*16_000))})));
  }
  private async deliver(route:Route,purpose:Purpose,role:'host'|'client',to:string,message:unknown):Promise<void>{
    if(route.kind==='direct')return this.wireDirect(route.conn,message);
    return this.wire(await this.link(purpose,role),to,message);
  }
  /** A direct socket is point to point: no `to`, no relay ACK. A closed or stalled socket after a record may have left is `unknown`, as on the relay. */
  private async wireDirect(conn:DirectConn,message:unknown):Promise<void>{
    for(const ciphertext of AuthenticatedCommunityTransport.parts(message)){
      if(this.closed||!conn.open)fail('COMMUNITY_CONNECTION_ENDED','unknown');
      // A peer that stopped draining is treated like a relay that stopped forwarding: end it, so the next channel uses the relay.
      if(conn.socket.bufferedAmount>4*1024*1024){this.endDirect(conn);fail('COMMUNITY_CONTROL_BUSY','unknown');}
      try{conn.socket.send(JSON.stringify({type:'data',ciphertext}));}catch{this.endDirect(conn);fail('COMMUNITY_CONNECTION_ENDED','unknown');}
      conn.lastData=performance.now();
    }
  }
  private async wire(link:Link,to:string,message:unknown):Promise<void>{
    for(const ciphertext of AuthenticatedCommunityTransport.parts(message)){
      const now=performance.now(),scheduled=Math.max(now,link.nextWrite);
      // Keep large encrypted Computer Use replies below the DO's 256 KiB/s control budget, including JSON/base64 overhead.
      link.nextWrite=scheduled+(ciphertext.length+256)/160;if(scheduled>now)await new Promise(r=>setTimeout(r,scheduled-now));
      if(this.closed)fail('COMMUNITY_CONNECTION_ENDED','unknown');
      const result=await link.client.sendRecord({to,id:randomUUID(),ciphertext});
      if(!result.reachable)fail('COMMUNITY_PEER_OFFLINE','unknown');}
  }
  /** One queue per peer device across both carriers: a peer's direct and relay records are still handled one at a time, in arrival order. */
  private enqueueInbound(purpose:Purpose,role:'host'|'client',record:CommunityRelayRecord,route:Route){
    if(this.closed)return;
    const key=purpose+':'+role+':'+record.from,n=this.queued.get(key)??0;if(n>=32)return;this.queued.set(key,n+1);
    const work=(this.inboundTails.get(key)??Promise.resolve()).then(()=>this.receive(purpose,role,record,route)).catch(()=>{}).finally(()=>{const n=this.queued.get(key)!-1;if(n)this.queued.set(key,n);else{this.queued.delete(key);this.inboundTails.delete(key);}});
    this.inboundTails.set(key,work);
  }
  private async receive(purpose:Purpose,role:'host'|'client',record:CommunityRelayRecord,route:Route){
    const value=exact(JSON.parse(decode.decode(communityBytes(record.ciphertext,48_000))),['v','group','index','count','total','part']);
    if(value.v!==1||!uid(value.group)||!Number.isSafeInteger(value.index)||!Number.isSafeInteger(value.count)||!Number.isSafeInteger(value.total)
      ||(value.total as number)<1||(value.total as number)>400_000||(value.count as number)!==Math.ceil((value.total as number)/16_000))return;
    const index=value.index as number,count=value.count as number,total=value.total as number,key=purpose+':'+role+':'+record.fromConnection+':'+value.group;
    for(const [id,p]of this.parts)if(p.until<=this.now())this.parts.delete(id);
    let part=this.parts.get(key);
    if(!part){if(index!==0||this.parts.size>=32)return;part={total,count,next:0,bytes:[],length:0,until:this.now()+5000};this.parts.set(key,part);}
    const bytes=communityBytes(value.part,16_000);
    if(part.next!==index||part.total!==total||part.count!==count||bytes.length!==Math.min(16_000,total-index*16_000)){this.parts.delete(key);return;}
    part.bytes.push(bytes);part.length+=bytes.length;part.next++;
    if(part.next!==part.count)return;this.parts.delete(key);
    const joined=new Uint8Array(total);let offset=0;for(const bytes of part.bytes){joined.set(bytes,offset);offset+=bytes.length;}
    const packet=JSON.parse(decode.decode(joined));await this.message(purpose,role,record,packet,route);
  }
  private async open(peer:CommunityComponentAuthorization,own:CommunityComponentAuthorization,purpose:Purpose):Promise<Channel>{
    for(const [id,ch]of this.channels)if(!ch.peer.isCurrent(this.now())||!ch.own.isCurrent(this.now())){clearTimeout(ch.timeout);this.channels.delete(id);}
    // A ready direct channel wins; otherwise the oldest ready one, so one peer's records keep to one route while it lasts.
    const ready=[...this.channels.values()].filter(c=>c.side==='sender'&&c.ready&&c.purpose===purpose&&c.peer.policyDigest===peer.policyDigest&&c.own.isCurrent(this.now())&&c.peer.isCurrent(this.now()));
    const existing=ready.find(c=>c.route.kind==='direct')??ready[0];if(existing)return existing;
    const key=purpose+':'+peer.policyDigest+':'+own.policyDigest,prior=this.pendingOpen.get(key);if(prior)return prior;
    const work=this.openNew(peer,own,purpose);this.pendingOpen.set(key,work);
    try{return await work;}finally{if(this.pendingOpen.get(key)===work)this.pendingOpen.delete(key);}
  }
  /**
   * Direct first when that peer sealed a fresh offer to this Mac, else the relay. Falling back is safe at any point here:
   * a channel carries a `request` (or a receipt read) only after it is ready, so a direct attempt that failed before
   * that sent nothing but handshake packets. Once a request was sealed, its outcome is the ledger's — never re-sent.
   */
  private async openNew(peer:CommunityComponentAuthorization,own:CommunityComponentAuthorization,purpose:Purpose):Promise<Channel>{
    if(this.openings.size>=16||this.channels.size>=32)fail('COMMUNITY_CONTROL_BUSY');
    // An admitted socket that is still open needs no offer (its token was spent on it); otherwise a fresh offer dials one.
    const pooled=this.directPooled(peer,own,purpose),offer=pooled?undefined:this.directOfferFor(peer,purpose);
    if(pooled||offer){let conn:DirectConn|undefined=pooled;
      try{conn??=await this.directConnect(offer!,own);const channel=await this.handshake(peer,own,purpose,{kind:'direct',conn},DIRECT_HANDSHAKE_MS);
        this.directBackoff.delete(purpose+':'+peer.body.agentDeviceId);return channel;}
      catch(error){
        const at=offer??(conn&&conn.address&&conn.port?{purpose,peerAgent:conn.peerAgent,boot:conn.boot,address:conn.address,port:conn.port}:undefined);
        if(at)this.directFailed(at,error);
        // A socket the receiver would not answer on is not reused: the next attempt dials with the newest sealed token.
        if(conn&&!this.directInUse(conn))this.endDirect(conn);
      }
    }
    return this.handshake(peer,own,purpose,RELAY,8000);
  }
  private async handshake(peer:CommunityComponentAuthorization,own:CommunityComponentAuthorization,purpose:Purpose,route:Route,deadline:number):Promise<Channel>{
    const instance=route.kind==='direct'?route.conn.id:(await this.link(purpose,'client')).connection.replaceAll('-','');
    const session=randomBytes(16).toString('hex'),ephemeral=await freshKey(),nonce=communityBase64(randomBytes(32));
    return new Promise<Channel>((resolve,reject)=>{
      const timeout=setTimeout(()=>{this.openings.delete(session);reject(new AuthenticatedCommunityError('COMMUNITY_HANDSHAKE_TIMEOUT','unknown'));},deadline);
      this.openings.set(session,{peer,own,key:ephemeral.key,publicKey:ephemeral.publicKey,nonce,instance,purpose,resolve,reject,timeout,route});
      void this.deliver(route,purpose,'client',peer.body.deviceId,{type:'hello',session,instance,senderAuthorization:own.envelope,
        senderEphemeral:ephemeral.publicKey,senderNonce:nonce}).catch(error=>{clearTimeout(timeout);this.openings.delete(session);reject(error);});
    });
  }
  private async message(purpose:Purpose,role:'host'|'client',record:CommunityRelayRecord,packet:Record<string,any>,route:Route){
    if(packet.type==='hello'&&role==='host'){
      exact(packet,['type','session','instance','senderAuthorization','senderEphemeral','senderNonce']);
      if(!/^[a-f0-9]{32}$/.test(packet.session)||packet.instance!==record.fromConnection.replaceAll('-','')||this.channels.size>=32)return;
      for(const [id,until]of this.helloSeen)if(until<=this.now())this.helloSeen.delete(id);
      const helloKey=record.fromConnection+':'+packet.session;if(this.helloSeen.has(helloKey)||this.helloSeen.size>=256)return;this.helloSeen.set(helloKey,this.now()+120_000);
      const peer=await this.identity.verifyAuthorization(packet.senderAuthorization,record.from);if(!peer.permits(purpose,this.now()))return;
      // A direct socket's `from` is the device its sealed offer was made to; the hello must be that same device and certificate.
      if(route.kind==='direct'&&(peer.policyDigest!==route.conn.peerPolicy||peer.body.agentDeviceId!==route.conn.peerAgent||purpose!==route.conn.purpose))return;
      const pinned=await this.peer(peer.body.agentDeviceId,purpose);if(pinned.policyDigest!==peer.policyDigest)return;
      const own=await this.authorization(purpose),ephemeral=await freshKey();
      const receiverBootId=route.kind==='direct'?route.conn.id:(await this.link(purpose,role)).connection.replaceAll('-','');
      const transcript:CommunityComponentHandshake={version:1,purpose,profileId:own.body.profileId,communityId:own.body.communityId,
        senderDeviceId:peer.body.deviceId,receiverDeviceId:own.body.deviceId,senderAgentDeviceId:peer.body.agentDeviceId,receiverAgentDeviceId:own.body.agentDeviceId,
        senderEnrollmentId:peer.body.enrollmentId,receiverEnrollmentId:own.body.enrollmentId,senderCertificateHash:peer.policyDigest,receiverCertificateHash:own.policyDigest,
        session:packet.session,instance:packet.instance,receiverBootId,senderEphemeral:packet.senderEphemeral,receiverEphemeral:ephemeral.publicKey,
        senderNonce:packet.senderNonce,receiverNonce:communityBase64(randomBytes(32))};
      const proof=communityBase64(await this.identity.signHandshake(purpose,'receiver',transcript,own,peer));
      const keys=await agreement(ephemeral.key,transcript.senderEphemeral,transcript,'receiver');
      const channel:Channel={side:'receiver',purpose,peer,own,role,remoteConnection:record.fromConnection,session:packet.session,transcript,keys,ready:false,sendSeq:0,receiveSeq:0,route};
      channel.timeout=setTimeout(()=>this.channels.delete(channel.session),8000);this.channels.set(channel.session,channel);
      await this.deliver(route,purpose,role,peer.body.deviceId,{type:'answer',session:packet.session,transcript,receiverAuthorization:own.envelope,proof,confirmation:await confirmation(keys,'receiver',proof)});return;
    }
    if(packet.type==='answer'&&role==='client'){
      exact(packet,['type','session','transcript','receiverAuthorization','proof','confirmation']);const opening=this.openings.get(packet.session);if(!opening||!sameRoute(opening.route,route))return;
      const peer=await this.identity.verifyAuthorization(packet.receiverAuthorization,record.from),t=packet.transcript as CommunityComponentHandshake;
      if(opening.answered||peer.policyDigest!==opening.peer.policyDigest||t.session!==packet.session||t.senderNonce!==opening.nonce||t.senderEphemeral!==opening.publicKey
        ||t.instance!==opening.instance||t.receiverBootId!==record.fromConnection.replaceAll('-','')||t.senderCertificateHash!==opening.own.policyDigest
        ||!await verifyCommunityComponentPeerProof(t,'receiver',peer,packet.proof,this.now()))return;
      opening.answered=true;
      const keys=await agreement(opening.key,t.receiverEphemeral,t,'sender');if(!await verifyConfirmation(keys,'receiver',packet.proof,packet.confirmation))return;
      const proof=communityBase64(await this.identity.signHandshake(purpose,'sender',t,opening.own,peer));
      const channel:Channel={side:'sender',purpose,peer,own:opening.own,role,remoteConnection:record.fromConnection,session:packet.session,transcript:t,keys,ready:false,sendSeq:0,receiveSeq:0,route};
      channel.resolve=()=>{clearTimeout(opening.timeout);this.openings.delete(packet.session);opening.resolve(channel);};channel.reject=opening.reject;
      this.channels.set(channel.session,channel);
      await this.deliver(route,purpose,role,peer.body.deviceId,{type:'finish',session:packet.session,proof,confirmation:await confirmation(keys,'sender',proof)});return;
    }
    const channel=this.channels.get(packet.session);if(!channel||!sameRoute(channel.route,route)||channel.purpose!==purpose||channel.role!==role||channel.peer.body.deviceId!==record.from||channel.remoteConnection!==record.fromConnection)return;
    if(packet.type==='finish'&&channel.side==='receiver'&&!channel.ready){
      exact(packet,['type','session','proof','confirmation']);if(!await verifyCommunityComponentPeerProof(channel.transcript,'sender',channel.peer,packet.proof,this.now())
        ||!await verifyConfirmation(channel.keys,'sender',packet.proof,packet.confirmation))return;
      clearTimeout(channel.timeout);channel.ready=true;this.noteRoute('in',channel);await this.seal(channel,{type:'ready'});
      void this.offerDirect(channel).catch(()=>{});return;
    }
    if(packet.type!=='sealed')return;exact(packet,['type','session','seq','box']);
    if(!channel.own.isCurrent(this.now())||!channel.peer.isCurrent(this.now())||!Number.isSafeInteger(packet.seq)||packet.seq!==channel.receiveSeq+1)return;
    const direction=channel.side==='sender'?'receiver':'sender',aad=utf8.encode('agentstoz.community-control/record/v1\0'+purpose+'\0'+packet.session+'\0'+direction+'\0'+packet.seq+'\0'+communityBase64(channel.keys.digest));
    const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:buffer(nonce(packet.seq,direction)),additionalData:buffer(aad)},channel.keys.receive,buffer(communityBytes(packet.box,300_000)));
    if(packet.seq!==channel.receiveSeq+1)return;channel.receiveSeq=packet.seq;const body=JSON.parse(decode.decode(clear));
    if(body.type==='ready'&&channel.side==='sender'&&!channel.ready){exact(body,['type']);channel.ready=true;this.noteRoute('out',channel);channel.resolve?.();channel.resolve=undefined;channel.reject=undefined;return;}
    if(channel.ready)await this.dispatch(channel,body);
  }
  private async seal(channel:Channel,body:Record<string,unknown>){
    const work=(channel.tail??Promise.resolve()).then(()=>this.sealNow(channel,body));
    channel.tail=work.catch(()=>{channel.ready=false;this.channels.delete(channel.session);});return work;
  }
  private async sealNow(channel:Channel,body:Record<string,unknown>){
    if(this.closed||this.channels.get(channel.session)!==channel)fail('COMMUNITY_CONNECTION_ENDED','unknown');
    if(!channel.own.isCurrent(this.now())||!channel.peer.isCurrent(this.now())||channel.sendSeq>=Number.MAX_SAFE_INTEGER)fail('COMMUNITY_CHANNEL_EXPIRED','unknown');
    const seq=++channel.sendSeq,direction=channel.side,aad=utf8.encode('agentstoz.community-control/record/v1\0'+channel.purpose+'\0'+channel.session+'\0'+direction+'\0'+seq+'\0'+communityBase64(channel.keys.digest));
    const clear=utf8.encode(JSON.stringify(body));if(clear.length>262_144)fail('COMMUNITY_CONTROL_RESPONSE_TOO_LARGE');
    const box=communityBase64(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:buffer(nonce(seq,direction)),additionalData:buffer(aad)},channel.keys.send,buffer(clear))));
    await this.deliver(channel.route,channel.purpose,channel.role,channel.peer.body.deviceId,{type:'sealed',session:channel.session,seq,box});
  }
  private async validRequest(row:Row):Promise<boolean>{
    const membership=await this.membership();return !!membership&&membership.profileId===row.profile&&membership.deviceId===row.toDevice
      &&membership.localEndpointIds.includes(row.targetEndpoint)&&membership.members.some(m=>m.endpointId===row.targetEndpoint&&m.deviceId===row.toDevice)
      &&membership.members.some(m=>m.endpointId===row.sourceEndpoint&&m.deviceId===row.fromDevice);
  }
  private async dispatch(channel:Channel,packet:Record<string,any>){
    // Only the device that opened this channel learns how to reach the receiver directly; an older Mac ignores the type.
    if(packet.type==='direct-offer'){if(channel.side==='sender')this.keepDirectOffer(channel,packet);return;}
    const own=this.storageIdentity;if(!own||!this.ledger)return;const ledger=this.ledger;
    if(packet.type==='request'&&channel.side==='receiver'){
      exact(packet,['type','controlId','sourceEndpointId','targetEndpointId','createdAt','request']);
      if(communityControlIdTime(packet.controlId)!==packet.createdAt||packet.createdAt<ledger.retiredBefore||!uid(packet.sourceEndpointId)||!uid(packet.targetEndpointId)||!Number.isSafeInteger(packet.createdAt)
        ||packet.createdAt>this.now()+5000||packet.createdAt<this.now()-30_000||!packet.request||typeof packet.request!=='object'||Array.isArray(packet.request)
        ||utf8.encode(JSON.stringify(packet.request)).length>65_536)return;
      const row:Row={id:packet.controlId,profile:channel.own.body.profileId,device:channel.own.body.agentDeviceId,direction:'in',fromDevice:channel.peer.body.agentDeviceId,
        toDevice:channel.own.body.agentDeviceId,sourceEndpoint:packet.sourceEndpointId,targetEndpoint:packet.targetEndpointId,purpose:channel.purpose,
        digest:hash(JSON.stringify(packet.request)),createdAt:packet.createdAt,state:'pending',request:packet.request,response:null,peerPolicy:channel.peer.policyDigest,ownPolicy:channel.own.policyDigest};
      if(!await this.validRequest(row))return;const prior=ledger.get(row.id);
      if(prior){if(prior.direction!=='in'||prior.digest!==row.digest||prior.sourceEndpoint!==row.sourceEndpoint||prior.targetEndpoint!==row.targetEndpoint||prior.fromDevice!==row.fromDevice||prior.purpose!==row.purpose||prior.peerPolicy!==row.peerPolicy||prior.ownPolicy!==row.ownPolicy)return;
        if(prior.response)await this.sendResponse(channel,prior);return;}
      ledger.put(row);
      try{this.inboundListener?.({controlId:row.id,purpose:row.purpose,route:channel.route.kind,sentAgoMs:this.now()-row.createdAt});}catch{/* a listener never breaks delivery */}
      await this.seal(channel,{type:'received',controlId:row.id});return;
    }
    if(packet.type==='receipt'&&channel.side==='receiver'){
      exact(packet,['type','controlId','sourceEndpointId']);const row=ledger.get(packet.controlId);
      const idTime=communityControlIdTime(packet.controlId);
      if(!row&&idTime!==null&&idTime<ledger.retiredBefore){
        await this.seal(channel,{type:'receipt-expired',controlId:packet.controlId,sourceEndpointId:packet.sourceEndpointId});return;}
      if(row&&row.direction==='in'&&row.fromDevice===channel.peer.body.agentDeviceId&&row.sourceEndpoint===packet.sourceEndpointId&&row.purpose===channel.purpose
        &&row.peerPolicy===channel.peer.policyDigest&&row.ownPolicy===channel.own.policyDigest&&row.response)
        await this.sendResponse(channel,row);return;
    }
    if(packet.type==='receipt-expired'&&channel.side==='sender'){
      exact(packet,['type','controlId','sourceEndpointId']);const row=ledger.get(packet.controlId);
      if(row&&row.direction==='out'&&!row.consumed&&row.toDevice===channel.peer.body.agentDeviceId&&row.sourceEndpoint===packet.sourceEndpointId
        &&row.purpose===channel.purpose&&row.peerPolicy===channel.peer.policyDigest&&row.ownPolicy===channel.own.policyDigest){row.receiptExpired=true;ledger.put(row);}return;
    }
    if((packet.type==='result-consumed'&&channel.side==='receiver')||(packet.type==='consumed-confirmed'&&channel.side==='sender')){
      exact(packet,['type','controlId','sourceEndpointId','targetEndpointId','digest','createdAt']);
      if(communityControlIdTime(packet.controlId)!==packet.createdAt||!uid(packet.sourceEndpointId)||!uid(packet.targetEndpointId)||typeof packet.digest!=='string'||!/^[a-f0-9]{64}$/.test(packet.digest))return;
      const row=ledger.get(packet.controlId),receiver=channel.side==='receiver';
      if(!row){
        if(receiver&&packet.createdAt<ledger.retiredBefore)await this.seal(channel,{...packet,type:'consumed-confirmed'});
        return;
      }
      if(row.direction!==(receiver?'in':'out')||row.createdAt!==packet.createdAt||row.digest!==packet.digest||row.sourceEndpoint!==packet.sourceEndpointId||row.targetEndpoint!==packet.targetEndpointId
        ||(receiver?row.fromDevice:row.toDevice)!==channel.peer.body.agentDeviceId||row.purpose!==channel.purpose
        ||row.peerPolicy!==channel.peer.policyDigest||row.ownPolicy!==channel.own.policyDigest||row.state!=='done')return;
      if(receiver){
        if(!row.response&&!row.consumed)return;row.consumed=true;row.response=null;row.request=null;ledger.put(row);
        await this.seal(channel,{...packet,type:'consumed-confirmed'});
      }else if(row.consumed){row.ackPending=false;ledger.put(row);}
      return;
    }
    if((packet.type==='response'||packet.type==='received')&&channel.side==='sender'){
      exact(packet,packet.type==='response'?['type','controlId','response']:['type','controlId']);const row=ledger.get(packet.controlId);
      if(!row||row.direction!=='out'||row.toDevice!==channel.peer.body.agentDeviceId||row.purpose!==channel.purpose||row.response||row.consumed
        ||row.peerPolicy!==channel.peer.policyDigest||row.ownPolicy!==channel.own.policyDigest)return;
      if(packet.type==='received'){row.state='pending';ledger.put(row);return;}
      if(!packet.response||typeof packet.response!=='object'||Array.isArray(packet.response)||utf8.encode(JSON.stringify(packet.response)).length>262_144)return;
      row.response=packet.response;row.state='done';row.request=null;ledger.put(row);
    }
  }
  async rpc(operation:CommunityControlOperation,profileId:string,deviceId:string,secret:string,args:Record<string,unknown>,purpose:Purpose='agent'):Promise<Record<string,any>>{
    if(this.closed)fail('COMMUNITY_CONNECTION_ENDED');
    this.prune();
    if(!['agent','teams'].includes(purpose))fail('COMMUNITY_CONTROL_INVALID');
    const pinnedTarget=operation==='control-send'&&Object.hasOwn(args,'expectedTargetDeviceId');
    exact(args,operation==='control-send'?['sourceEndpointId','targetEndpointId','request',...(pinnedTarget?['expectedTargetDeviceId']:[])]:operation==='control-result'?['sourceEndpointId','controlIds']:
      operation==='control-respond'?['controlId','response']:operation==='control-inbox'?[]:['unsupported-operation']);
    if(pinnedTarget&&!uid(args.expectedTargetDeviceId))fail('COMMUNITY_CONTROL_INVALID');
    if(!uid(profileId)||!uid(deviceId)||typeof secret!=='string'||secret.length<32)fail('COMMUNITY_CONTROL_IDENTITY_REQUIRED');
    const ledger=this.store(profileId,deviceId,secret);ledger.compact();
    for(const row of ledger.pendingConsumption())void this.sendConsumed(row).catch(()=>{});
    if(operation==='control-respond'){
      const row=ledger.get(String(args.controlId));if(!row||row.direction!=='in'||row.profile!==profileId||row.device!==deviceId)return {responded:false};
      if(row.response||row.state!=='taken')return {responded:false};if(!args.response||typeof args.response!=='object'||Array.isArray(args.response)||utf8.encode(JSON.stringify(args.response)).length>250_000)fail('COMMUNITY_CONTROL_RESPONSE_TOO_LARGE');
      row.state='done';row.request=null;row.response=args.response as Record<string,unknown>;ledger.put(row);
      void this.deliverResult(row).catch(()=>{});return {responded:true};
    }
    if(operation==='control-result'){
      const ids=args.controlIds;if(!Array.isArray(ids)||ids.length<1||ids.length>16||new Set(ids).size!==ids.length||!uid(args.sourceEndpointId)||ids.some(id=>!uid(id)))fail('COMMUNITY_CONTROL_INVALID');
      const results:unknown[]=[],waiting:string[]=[],unreached:{controlId:string;code:string}[]=[];
      for(const id of ids){const row=ledger.get(id);
        const idTime=communityControlIdTime(id);
        if(!row&&idTime!==null&&idTime<ledger.retiredBefore)fail('COMMUNITY_CONTROL_RECEIPT_EXPIRED','unknown');
        if(!row||row.direction!=='out'||row.sourceEndpoint!==args.sourceEndpointId||row.profile!==profileId||row.device!==deviceId)continue;
        if(row.receiptExpired)fail('COMMUNITY_CONTROL_RECEIPT_EXPIRED','unknown');
        // Said on every read, not once: a late-answer reader must not take it from the call that is still waiting.
        if(row.state==='unreached'){unreached.push({controlId:id,code:row.unreachedCode??'COMMUNITY_CONTROL_UNAVAILABLE'});continue;}
        if(row.response&&!row.consumed){results.push({controlId:id,response:row.response});row.consumed=true;
          if(communityControlIdTime(row.id)===row.createdAt){row.response=null;row.request=null;row.ackPending=true;}ledger.put(row);if(row.ackPending)void this.sendConsumed(row).catch(()=>{});}
        else if(!row.consumed&&!row.response){waiting.push(id);void this.queryReceipt(row).catch(()=>{});}}
      return unreached.length?{results,waiting,unreached}:{results,waiting};
    }
    const own=await this.self(profileId,deviceId,purpose),membership=await this.membership();
    if(!membership||membership.profileId!==profileId||membership.deviceId!==deviceId)fail('COMMUNITY_CONTROL_NOT_IN_COMMUNITY');
    await this.link(purpose,'host');this.ensureDirectListener();
    if(operation==='control-inbox'){
      const controls:unknown[]=[],cutoff=ledger.retiredBefore;
      for(const row of ledger.pending(purpose)){
        if(row.createdAt<cutoff){ledger.claim(row.id);continue;}
        if(!await this.validRequest(row))continue;
        const active=await this.peer(row.fromDevice,purpose).catch(()=>null);if(!active||active.policyDigest!==row.peerPolicy||own.policyDigest!==row.ownPolicy)continue;
        const taken=ledger.claim(row.id);if(!taken)continue;
        controls.push({controlId:taken.id,fromEndpointId:taken.sourceEndpoint,toEndpointId:taken.targetEndpoint,fromDeviceId:taken.fromDevice,
          fromName:active.body.name,request:taken.request,transportPurpose:taken.purpose});
        if(controls.length===INBOX_BATCH)break;
      }return {controls};
    }
    if(operation!=='control-send'||!uid(args.sourceEndpointId)||!uid(args.targetEndpointId)||!membership.localEndpointIds.includes(args.sourceEndpointId)
      ||!args.request||typeof args.request!=='object'||Array.isArray(args.request)||utf8.encode(JSON.stringify(args.request)).length>65_536)fail('COMMUNITY_CONTROL_INVALID');
    const target=membership.members.find(m=>m.endpointId===args.targetEndpointId&&m.deviceId!==deviceId);
    if(!target||pinnedTarget&&target.deviceId!==args.expectedTargetDeviceId)fail('COMMUNITY_CONTROL_TARGET_UNAVAILABLE');
    const peer=await this.peer(target.deviceId,purpose),pendingKey=purpose+':'+peer.body.deviceId,n=this.queued.get('out:'+pendingKey)??0;if(n>=8)fail('COMMUNITY_CONTROL_BUSY');
    const at=this.now();if(at<ledger.retiredBefore)fail('COMMUNITY_CONTROL_CLOCK_REGRESSED');
    const row:Row={id:communityControlId(at),profile:profileId,device:deviceId,direction:'out',fromDevice:deviceId,toDevice:target.deviceId,
      sourceEndpoint:args.sourceEndpointId,targetEndpoint:args.targetEndpointId,purpose,digest:hash(JSON.stringify(args.request)),createdAt:at,state:'prepared',request:args.request as Record<string,unknown>,response:null,
      peerPolicy:peer.policyDigest,ownPolicy:own.policyDigest};
    ledger.put(row);this.queued.set('out:'+pendingKey,n+1);
    // Return the durable original ID before I/O. A failure while sealing the request is an unknown outcome, never an unsent
    // retry: part of it may have left. A channel that never opened is different. The request is sealed only on a ready
    // channel, a late answer to a timed-out hello is dropped (its opening is gone), and a receipt read never turns into an
    // execution request — so that row was not sent, and the caller is told so (`unreached`) instead of waiting out its
    // deadline with an unknown outcome. Before 2026-11-08 a Mac whose sidecar was not on the relay looked exactly like a
    // Mac that took the request and never answered (1호).
    const generation=this.generation,settle=(state:'unknown'|'unreached',code?:string)=>{
      if(this.closed||generation!==this.generation)return;const current=ledger.get(row.id);if(!current||current.response||current.consumed)return;
      if(state==='unreached'){current.state='unreached';current.request=null;current.consumed=true;current.unreachedCode=code;}else current.state='unknown';
      ledger.put(current);};
    void this.open(peer,own,purpose).then(
      channel=>this.seal(channel,{type:'request',controlId:row.id,sourceEndpointId:row.sourceEndpoint,targetEndpointId:row.targetEndpoint,createdAt:row.createdAt,request:row.request})
        .catch(()=>settle('unknown')),
      error=>settle('unreached',error instanceof AuthenticatedCommunityError&&/^COMMUNITY_[A-Z_]{1,60}$/.test(error.code)?error.code:'COMMUNITY_CONTROL_UNAVAILABLE'))
      .catch(()=>{}).finally(()=>{const n=(this.queued.get('out:'+pendingKey)??1)-1;if(n)this.queued.set('out:'+pendingKey,n);else this.queued.delete('out:'+pendingKey);});
    return {controlId:row.id,targetDeviceId:target.deviceId};
  }
  private receiptReads=new Set<string>();
  private receiptReadAt=new Map<string,number>();
  private async sendConsumed(row:Row){
    const key='consumed:'+row.id;
    if(this.receiptReads.has(key)||(this.receiptReadAt.get(key)??0)>this.now()-1000)return;this.receiptReads.add(key);this.receiptReadAt.set(key,this.now());
    try{
      const own=await this.authorization(row.purpose),peer=await this.peer(row.toDevice,row.purpose);
      if(own.policyDigest!==row.ownPolicy||peer.policyDigest!==row.peerPolicy)return;
      const channel=await this.open(peer,own,row.purpose);
      await this.seal(channel,{type:'result-consumed',controlId:row.id,sourceEndpointId:row.sourceEndpoint,targetEndpointId:row.targetEndpoint,digest:row.digest,createdAt:row.createdAt});
    }finally{this.receiptReads.delete(key);}
  }
  private async queryReceipt(row:Row){
    if(this.receiptReads.has(row.id)||(this.receiptReadAt.get(row.id)??0)>this.now()-1000)return;this.receiptReads.add(row.id);this.receiptReadAt.set(row.id,this.now());
    for(const [id,at]of this.receiptReadAt)if(at<this.now()-60_000)this.receiptReadAt.delete(id);
    try {const own=await this.authorization(row.purpose),peer=await this.peer(row.toDevice,row.purpose),channel=await this.open(peer,own,row.purpose);
      await this.seal(channel,{type:'receipt',controlId:row.id,sourceEndpointId:row.sourceEndpoint});}
    finally {this.receiptReads.delete(row.id);}
  }
  private async deliverResult(row:Row){
    let channel=[...this.channels.values()].find(c=>c.side==='receiver'&&c.ready&&c.purpose===row.purpose&&c.peer.body.agentDeviceId===row.fromDevice&&c.peer.policyDigest===row.peerPolicy&&c.own.policyDigest===row.ownPolicy&&c.peer.isCurrent(this.now())&&c.own.isCurrent(this.now()));
    // Receipt reads can establish a fresh authenticated channel. A result is never turned into a fresh execution request.
    if(channel)await this.sendResponse(channel,row);
  }
  private async sendResponse(channel:Channel,row:Row){
    const key=channel.session+':'+row.id;if(this.responseDeliveries.has(key))return;this.responseDeliveries.add(key);
    try{await this.seal(channel,{type:'response',controlId:row.id,response:row.response});}finally{this.responseDeliveries.delete(key);}
  }
  // ---- Direct (Tailscale) route ------------------------------------------------------------------------------------
  /** Receiving side. At most one listener, on the single tailnet IPv4; re-planned at most every 30 s, when an address changes or appears. */
  private ensureDirectListener(){
    const network=this.directNetwork;if(!network||this.closed||this.directListening)return;
    const now=this.now();if(this.directCheckedAt&&now-this.directCheckedAt<DIRECT_ADDRESS_CHECK_MS)return;this.directCheckedAt=now;
    const address=network.localAddress();if(this.directListener&&this.directListener.address===address)return;
    this.stopDirectListener();if(!address){this.directState={state:'no-tailnet'};return;}
    const boot=directHex();
    this.directListening=network.listen(address,socket=>this.acceptDirect(socket)).then(listener=>{
      if(this.closed){listener.close();return;}
      this.directListener={address,port:listener.port,boot,close:()=>listener.close()};this.directState={state:'listening'};
    },()=>{this.directState={state:'failed',code:'COMMUNITY_DIRECT_LISTEN_FAILED'};}).finally(()=>{this.directListening=undefined;});
  }
  private stopDirectListener(){
    const listener=this.directListener;this.directListener=undefined;if(!listener)return;
    try{listener.close();}catch{}for(const conn of [...this.directConns])if(conn.role==='host')this.endDirect(conn);
    // Every token named that listener's boot; none can admit anything now.
    this.directTokens.clear();this.directState={state:'off'};
  }
  /**
   * An inbound socket proves nothing until it answers this socket's fresh challenge with the HMAC of a token this Mac
   * sealed to one peer. Before that it costs no signature, no ledger row and no directory read.
   */
  private acceptDirect(socket:CommunityDirectInbound):CommunityDirectHandlers{
    const listener=this.directListener,source=tailnetRemoteIpv4(socket.remoteAddress),hosts=[...this.directConns].filter(c=>c.role==='host').length;
    if(!listener||this.closed||!source||hosts>=DIRECT_INBOUND_MAX||this.directPending>=DIRECT_PENDING_MAX||(this.directPendingBySource.get(source)??0)>=DIRECT_PENDING_PER_SOURCE){
      try{socket.close(1008,'refused');}catch{}return {onMessage(){},onClose(){}};}
    const challenge=randomBytes(32).toString('base64url');let conn:DirectConn|undefined,settled=false;
    this.directPending++;this.directPendingBySource.set(source,(this.directPendingBySource.get(source)??0)+1);
    const settle=()=>{if(settled)return;settled=true;this.directPending--;clearTimeout(timer);
      const left=(this.directPendingBySource.get(source)??1)-1;if(left>0)this.directPendingBySource.set(source,left);else this.directPendingBySource.delete(source);};
    const refuse=()=>{settle();try{socket.close(1008,'refused');}catch{}};
    const timer=setTimeout(refuse,DIRECT_ADMIT_MS);
    try{socket.send(JSON.stringify({type:'challenge',v:1,boot:listener.boot,challenge}));}catch{refuse();}
    return {
      onMessage:text=>{
        if(conn){this.directFrame(conn,text);return;}if(settled)return;
        let admit:Record<string,unknown>;try{admit=exact(JSON.parse(text),['type','v','tokenId','connection','mac']);}catch{return refuse();}
        const token=isDirectHex(admit.tokenId)?this.directTokens.get(admit.tokenId):undefined;
        if(admit.type!=='admit'||admit.v!==1||!token||!isDirectHex(admit.connection)||token.expiresAt<=this.now()||token.boot!==listener.boot||this.directListener!==listener
          ||!communityDirectAdmitValid(token.token,{tokenId:admit.tokenId as string,boot:listener.boot,challenge,connection:admit.connection},admit.mac))return refuse();
        settle();
        // One token admits one socket, and one socket per peer and purpose stays: a newer admission replaces the older.
        this.directTokens.delete(admit.tokenId as string);
        for(const old of [...this.directConns])if(old.role==='host'&&old.purpose===token.purpose&&old.peerAgent===token.peerAgent)this.endDirect(old);
        const at=performance.now();
        conn={id:directHex(),remote:admit.connection,peerDevice:token.peerDevice,peerAgent:token.peerAgent,peerPolicy:token.peerPolicy,purpose:token.purpose,role:'host',socket,open:true,boot:listener.boot,lastIn:at,lastData:at};
        this.directConns.add(conn);try{socket.send(JSON.stringify({type:'admitted',v:1,connection:conn.id}));}catch{this.endDirect(conn);return;}this.startBeat(conn);
      },
      onClose:()=>{settle();if(conn)this.endDirect(conn);},
    };
  }
  /** After admission only `data` and `beat` frames exist; anything else, or an oversized frame, ends the socket. */
  private directFrame(conn:DirectConn,text:string){
    if(!conn.open)return;if(text.length>COMMUNITY_DIRECT_FRAME_BYTES)return this.endDirect(conn);
    let frame:Record<string,unknown>;try{frame=JSON.parse(text);}catch{return this.endDirect(conn);}
    conn.lastIn=performance.now();
    if(frame?.type==='beat'&&Object.keys(frame).length===1)return;
    if(frame?.type!=='data'||typeof frame.ciphertext!=='string'||Object.keys(frame).length!==2)return this.endDirect(conn);
    conn.lastData=conn.lastIn;
    this.enqueueInbound(conn.purpose,conn.role,{from:conn.peerDevice,fromConnection:conn.remote,id:'',ciphertext:frame.ciphertext},{kind:'direct',conn});
  }
  private directInUse(conn:DirectConn){
    for(const ch of this.channels.values())if(ch.route.kind==='direct'&&ch.route.conn===conn)return true;
    for(const o of this.openings.values())if(o.route.kind==='direct'&&o.route.conn===conn)return true;
    return false;
  }
  /** Both sides beat; a socket that went silent (no ACK exists on this carrier) or sat idle with no channel is ended. Real time, like the relay's lease timers. */
  private startBeat(conn:DirectConn){
    const timing=this.directNetwork?.timing??COMMUNITY_DIRECT_TIMING;
    conn.beat=setInterval(()=>{
      if(!conn.open)return clearInterval(conn.beat);const at=performance.now();
      if(at-conn.lastIn>timing.silentMs||(at-conn.lastData>timing.idleMs&&!this.directInUse(conn)))return this.endDirect(conn);
      try{conn.socket.send('{"type":"beat"}');}catch{this.endDirect(conn);}
    },timing.beatMs);
    (conn.beat as {unref?:()=>void}).unref?.();
  }
  private endDirect(conn:DirectConn){
    if(!conn.open)return;conn.open=false;clearInterval(conn.beat);this.directConns.delete(conn);try{conn.socket.close(1000,'end');}catch{}
    for(const [session,ch]of this.channels)if(ch.route.kind==='direct'&&ch.route.conn===conn){clearTimeout(ch.timeout);this.channels.delete(session);ch.reject?.(new AuthenticatedCommunityError('COMMUNITY_CONNECTION_ENDED','unknown'));}
    for(const [session,o]of this.openings)if(o.route.kind==='direct'&&o.route.conn===conn){clearTimeout(o.timeout);this.openings.delete(session);o.reject(new AuthenticatedCommunityError('COMMUNITY_CONNECTION_ENDED','unknown'));}
  }
  /**
   * Seal an offer to the device whose channel just became ready on this (receiving) Mac. Always after a relay channel —
   * that peer has no working offer, or its direct attempt failed and its own backoff decides — and after a direct one
   * only when its token is past half its life.
   */
  private async offerDirect(channel:Channel){
    const listener=this.directListener;if(!listener||this.closed||channel.side!=='receiver')return;
    const key=channel.purpose+':'+channel.peer.body.agentDeviceId,now=this.now();
    const live=[...this.directTokens.entries()].filter(([,t])=>t.key===key&&t.boot===listener.boot&&t.expiresAt>now).sort((a,b)=>b[1].issuedAt-a[1].issuedAt);
    if(channel.route.kind==='direct'&&live[0]&&live[0][1].issuedAt>now-COMMUNITY_DIRECT_TOKEN_MS/2)return;
    for(const [id]of live.slice(1))this.directTokens.delete(id);
    while(this.directTokens.size>=DIRECT_TOKENS_MAX){const oldest=[...this.directTokens.entries()].sort((a,b)=>a[1].issuedAt-b[1].issuedAt)[0];if(!oldest)break;this.directTokens.delete(oldest[0]);}
    const tokenId=directHex(),token=randomBytes(32),expiresAt=now+COMMUNITY_DIRECT_TOKEN_MS;
    this.directTokens.set(tokenId,{token,key,boot:listener.boot,peerDevice:channel.peer.body.deviceId,peerAgent:channel.peer.body.agentDeviceId,
      peerPolicy:channel.peer.policyDigest,purpose:channel.purpose,expiresAt,issuedAt:now});
    await this.seal(channel,{type:'direct-offer',address:listener.address,port:listener.port,boot:listener.boot,tokenId,token:token.toString('base64url'),expiresAt});
  }
  private keepDirectOffer(channel:Channel,packet:Record<string,unknown>){
    if(!this.directNetwork||this.closed)return;const offer=parseCommunityDirectOffer(packet,this.now());if(!offer)return;
    const key=channel.purpose+':'+channel.peer.body.agentDeviceId;
    if(!this.directOffers.has(key))while(this.directOffers.size>=DIRECT_OFFERS_MAX){const first=this.directOffers.keys().next().value;if(first===undefined)break;this.directOffers.delete(first);}
    this.directOffers.set(key,{...offer,peerDevice:channel.peer.body.deviceId,peerAgent:channel.peer.body.agentDeviceId,peerPolicy:channel.peer.policyDigest,purpose:channel.purpose});
  }
  private directOfferFor(peer:CommunityComponentAuthorization,purpose:Purpose):DirectOfferRow|undefined{
    const key=purpose+':'+peer.body.agentDeviceId,offer=this.directOffers.get(key),now=this.now();
    if(!this.directNetwork||!offer||offer.peerPolicy!==peer.policyDigest||offer.peerDevice!==peer.body.deviceId||offer.expiresAt<=now+5000)return undefined;
    const back=this.directBackoff.get(key);
    if(back&&back.until>now&&back.boot===offer.boot&&back.address===offer.address&&back.port===offer.port)return undefined;
    return offer;
  }
  private directPooled(peer:CommunityComponentAuthorization,own:CommunityComponentAuthorization,purpose:Purpose):DirectConn|undefined{
    if(!this.directNetwork)return undefined;
    return [...this.directConns].find(c=>c.role==='client'&&c.open&&c.purpose===purpose&&c.peerAgent===peer.body.agentDeviceId&&c.peerDevice===peer.body.deviceId
      &&c.peerPolicy===peer.policyDigest&&c.ownPolicy===own.policyDigest);
  }
  private directFailed(offer:{purpose:Purpose;peerAgent:string;boot:string;address:string;port:number},error:unknown){
    const key=offer.purpose+':'+offer.peerAgent,prior=this.directBackoff.get(key),now=this.now();
    const same=prior&&prior.boot===offer.boot&&prior.address===offer.address&&prior.port===offer.port,failures=same?prior.failures+1:1;
    const code=error instanceof AuthenticatedCommunityError&&/^COMMUNITY_[A-Z_]{1,60}$/.test(error.code)?error.code:'COMMUNITY_DIRECT_UNAVAILABLE';
    this.directBackoff.set(key,{until:now+Math.min(DIRECT_BACKOFF_MAX_MS,DIRECT_BACKOFF_MS*2**(failures-1)),failures,boot:offer.boot,address:offer.address,port:offer.port,code,at:now});
  }
  /** Sending side: one admitted socket per peer, purpose and listener boot, shared by that peer's channels while it stays open. */
  private directConnect(offer:DirectOfferRow,own:CommunityComponentAuthorization):Promise<DirectConn>{
    const open=[...this.directConns].find(c=>c.role==='client'&&c.open&&c.purpose===offer.purpose&&c.peerAgent===offer.peerAgent&&c.boot===offer.boot
      &&c.peerPolicy===offer.peerPolicy&&c.ownPolicy===own.policyDigest);
    if(open)return Promise.resolve(open);
    const key=offer.purpose+':'+offer.peerAgent+':'+offer.boot+':'+own.policyDigest,prior=this.directDials.get(key);if(prior)return prior;
    const network=this.directNetwork!,id=directHex(),token=Buffer.from(offer.token,'base64url');
    const work=new Promise<DirectConn>((resolve,reject)=>{
      let conn:DirectConn|undefined,settled=false,socket!:Promise<CommunityDirectSocket>;
      const finish=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);this.directDialAborts.delete(finish);
        if(error){void socket?.then(s=>{try{s.close(1000,'end');}catch{}},()=>{});reject(error);}else resolve(conn!);};
      this.directDialAborts.add(finish);
      const timer=setTimeout(()=>finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_TIMEOUT')),DIRECT_DIAL_MS+DIRECT_ADMIT_MS);
      socket=network.dial(offer.address,offer.port,{
        onMessage:text=>{
          if(conn){this.directFrame(conn,text);return;}if(settled)return;
          let m:Record<string,unknown>;try{m=JSON.parse(text);}catch{return finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_REFUSED'));}
          try{
            if(m?.type==='challenge'){exact(m,['type','v','boot','challenge']);
              if(m.v!==1||m.boot!==offer.boot||typeof m.challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(m.challenge))return finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_REFUSED'));
              const mac=communityDirectAdmitMac(token,{tokenId:offer.tokenId,boot:offer.boot,challenge:m.challenge,connection:id});
              // The socket resolves on open; the challenge can only arrive after that, but a test network may be synchronous.
              void Promise.resolve().then(()=>socket).then(s=>s.send(JSON.stringify({type:'admit',v:1,tokenId:offer.tokenId,connection:id,mac}))).catch(()=>finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_REFUSED')));
              return;
            }
            if(m?.type==='admitted'){exact(m,['type','v','connection']);if(m.v!==1||!isDirectHex(m.connection))return finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_REFUSED'));
              void socket.then(s=>{if(settled||this.closed){try{s.close(1000,'end');}catch{}finish(new AuthenticatedCommunityError('COMMUNITY_CONNECTION_ENDED'));return;}
                const at=performance.now();
                conn={id,remote:m.connection as string,peerDevice:offer.peerDevice,peerAgent:offer.peerAgent,peerPolicy:offer.peerPolicy,purpose:offer.purpose,role:'client',socket:s,open:true,boot:offer.boot,
                  ownPolicy:own.policyDigest,address:offer.address,port:offer.port,lastIn:at,lastData:at};
                // The receiver spent this token on the socket; the next socket needs the fresh one it seals on the channel.
                const held=offer.purpose+':'+offer.peerAgent;if(this.directOffers.get(held)?.tokenId===offer.tokenId)this.directOffers.delete(held);
                this.directConns.add(conn);this.startBeat(conn);finish();},()=>finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_UNREACHABLE')));
              return;
            }
          }catch{return finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_REFUSED'));}
          finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_REFUSED'));
        },
        onClose:()=>{if(conn)this.endDirect(conn);else finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_REFUSED'));},
      },DIRECT_DIAL_MS);
      socket.catch(()=>finish(new AuthenticatedCommunityError('COMMUNITY_DIRECT_UNREACHABLE')));
    });
    this.directDials.set(key,work);
    void work.then(()=>{},()=>{}).finally(()=>{if(this.directDials.get(key)===work)this.directDials.delete(key);});
    return work;
  }
  private noteRoute(direction:'in'|'out',channel:Channel){
    const key=direction+':'+channel.purpose+':'+channel.peer.body.agentDeviceId;
    if(!this.routeNotes.has(key)&&this.routeNotes.size>=256){const first=this.routeNotes.keys().next().value;if(first!==undefined)this.routeNotes.delete(first);}
    this.routeNotes.set(key,{route:channel.route.kind,at:this.now()});
  }
  /**
   * Read-only, for this Mac's own screens and helpdesk step checks (never the phone DTO). No addresses, ports, tokens or
   * Tailscale names: only which route the last channel each way became ready on, and whether direct is offered or backing off.
   */
  routeStatus():CommunityDirectRouteStatus{
    const now=this.now(),peers=new Map<string,CommunityDirectRouteStatus['peers'][number]>();
    const row=(purpose:Purpose,agentDeviceId:string)=>{const key=purpose+':'+agentDeviceId;let value=peers.get(key);
      if(!value){value={purpose,agentDeviceId,lastOut:null,lastIn:null,direct:'none',directFailure:null};peers.set(key,value);}return value;};
    for(const [key,note]of this.routeNotes){const [direction,purpose,agent]=key.split(':') as ['in'|'out',Purpose,string];const r=row(purpose,agent);
      if(direction==='out')r.lastOut={route:note.route,at:note.at};else r.lastIn={route:note.route,at:note.at};}
    for(const offer of this.directOffers.values())if(offer.expiresAt>now)row(offer.purpose,offer.peerAgent).direct='offered';
    for(const conn of this.directConns)if(conn.role==='client'&&conn.open)row(conn.purpose,conn.peerAgent).direct='offered';
    for(const [key,back]of this.directBackoff){const [purpose,agent]=key.split(':') as [Purpose,string];const r=row(purpose,agent);
      r.directFailure={code:back.code,at:back.at};if(back.until>now)r.direct='backoff';}
    return {version:1,listener:this.directNetwork?this.directState.state:'unavailable',...(this.directState.code?{listenerCode:this.directState.code}:{}),
      listenerCheckedAt:this.directCheckedAt||null,peers:[...peers.values()].slice(0,64)};
  }
  close(){if(this.closed)return;this.closed=true;++this.generation;
    const attempts=[...this.links.values()];this.links.clear();
    for(const attempt of attempts){attempt.reject(new AuthenticatedCommunityError('COMMUNITY_CONNECTION_ENDED'));attempt.client?.close();}
    this.stopDirectListener();for(const conn of [...this.directConns])this.endDirect(conn);this.directOffers.clear();
    for(const abort of [...this.directDialAborts])abort(new AuthenticatedCommunityError('COMMUNITY_CONNECTION_ENDED'));this.directDials.clear();
    for(const open of this.openings.values()){clearTimeout(open.timeout);open.reject(new Error('COMMUNITY_CONNECTION_ENDED'));}this.openings.clear();
    for(const channel of this.channels.values())clearTimeout(channel.timeout);this.channels.clear();this.parts.clear();this.pendingOpen.clear();this.helloSeen.clear();this.responseDeliveries.clear();
    this.ownCache.clear();this.directoryCache.clear();this.receiptReadAt.clear();this.storageIdentity=undefined;this.ledger?.close();this.ledger=undefined;}
}

/** Bun's documented header-capable client; no TLS bypass, proxy override or browser-profile credentials. */
export function createBunCommunityRelaySockets():CommunityRelaySocketFactory {
  return {open:input=>new Promise((resolve,reject)=>{
    if(typeof Bun==='undefined'||!input.url.startsWith('wss://'))return reject(new Error('Bun WSS transport required'));
    const BunSocket=WebSocket as unknown as {new(url:string,options:{headers:Record<string,string>;perMessageDeflate:boolean}):WebSocket};
    if(input.signal.aborted)return reject(new Error('Community connection ended'));
    const socket=new BunSocket(input.url,{headers:{Authorization:input.authorization},perMessageDeflate:false});
    let opened=false;
    const abort=()=>{
      reject(new Error('Community connection ended'));
      try{socket.close(1000,'Connection ended');}catch{/* The native socket may already be closed. */}
    };
    input.signal.addEventListener('abort',abort,{once:true});
    socket.addEventListener('message',event=>{if(typeof event.data==='string')input.onMessage(event.data);else socket.close(1003,'Text records required');});
    socket.addEventListener('close',()=>{
      input.signal.removeEventListener('abort',abort);
      if(!opened)reject(new Error('Community connection refused'));
      input.onClose();
    });
    socket.addEventListener('error',()=>{if(!opened)reject(new Error('Community connection failed'));});
    socket.addEventListener('open',()=>{
      if(input.signal.aborted){abort();return;}
      input.signal.removeEventListener('abort',abort);
      opened=true;
      resolve({send:text=>socket.send(text),close:(code,reason)=>socket.close(code,reason),get bufferedAmount(){return socket.bufferedAmount;}});
    });
  })};
}
