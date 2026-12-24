import {Database} from 'bun:sqlite';
import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {chmodSync,existsSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {createProductionPromptGuideKeyProvider,promptGuideDirectory,type PromptGuideKeyProvider} from './promptGuideKeyProvider';
import {normalizeOpsReceipt,OpsRequestError,type OPS_EXTERNAL_QUESTION_ACCESS,type OpsRequestReceipt} from './opsRequestProtocol';
import type {OpsFanoutPlan,OpsFanoutRecipient} from './opsRequestFanout';
import {hallReportRetryEndpoints} from './hallReport';
import {OPS_VOICE_RECOVERY_AMBIGUOUS,OPS_SENT_UNREACHED_HOLD_MS,opsSentSettled,type OpsSentFailure,type OpsSentFanout,type OpsSentFanoutDevice,type OpsSentFanoutSkip,
  type OpsSentLedgerPage,type OpsSentRequest} from './opsSentLedgerModel';

/**
 * What this Mac sent to other community OPS devices, for the 「아젠투지 대화」 window (2026-11-07). Before this the sender
 * kept only the last request ID in the browser; the receiver's ledger (src/opsRequestStore.ts) is on the other device.
 *
 * Written by the one OPS dispatch (src/opsRequestDispatch.ts) that the app, the phone and the MCP tools all go through, so
 * every sent request appears here once. A request is written **before** it is sent: if that write fails nothing is sent,
 * so a request whose outcome becomes unknown is never missing from the window that offers 「같은 요청 확인」.
 *
 * Same storage as the receiver's ledger: AES-256-GCM bodies keyed by a Keychain/DPAPI key of its own namespace, 0600,
 * no symlinks. Task text and results exist on disk only as ciphertext. It is a record, not memory: nothing here is saved
 * to long-term or common memory, and fan-out answers stay per device.
 */
export interface OpsSentLedgerLimits {maxRequests:number;maxFanouts:number;retentionMs:number}
export const OPS_SENT_LEDGER_LIMITS:OpsSentLedgerLimits={maxRequests:1000,maxFanouts:200,retentionMs:30*24*60*60_000};
/** The dispatch's view of the ledger; tests and hosts without one pass nothing. */
/**
 * A read-only question's `access` (2026-12-11). Kept on the row, never in any page, phone or window answer: every later
 * send of the same ID (the follow-up timer, 「같은 요청 다시 보내기」, 「같은 질문 다시 보내기」) carries it again, because
 * the receiver that never admitted the first attempt would otherwise run the question as an ordinary task.
 */
export type OpsSentAccess=typeof OPS_EXTERNAL_QUESTION_ACCESS;
/** What the ledger knows of an ID being sent: the access its first send carried, which every later send keeps. */
export interface OpsSentAdmission {access?:OpsSentAccess}
export const OPS_SENT_MODE_CHANGED='이 요청 ID는 일반 작업으로 이미 보냈습니다. 읽기 전용 질문은 새 요청으로 보내세요. 보내지 않았습니다.';
export interface OpsSentLedgerPort {
  /** Returns the original send's access when the row already had one; a caller sends with it whatever it asked for. */
  beginRequest(input:{requestId:string;endpointId:string;deviceId:string;displayName:string;text:string;voiceScope?:string;phoneRoom?:PhoneRoomRequestOwner;access?:OpsSentAccess;sentBy?:'ai'},at:number):Promise<OpsSentAdmission|void>;
  requestRecipient?(requestId:string,now:number):Promise<{endpointId:string;deviceId:string}|null>;
  voiceRequestRoute?(requestId:string,scope:string,now:number):Promise<{endpointId:string;deviceId:string}|null>;
  requestTerminalReceipt?(requestId:string,deviceId:string,now:number,voiceScope?:string):Promise<OpsRequestReceipt|null>;
  recordRequest(requestId:string,change:{receipt?:OpsRequestReceipt;failure?:OpsSentFailure;check?:OpsSentFailure},at:number,expectedDeviceId?:string):Promise<void>;
  /** Admit the delivery plan once, then return the original recipients when this question is retried. */
  beginFanout(input:BeginFanoutInput,at:number):Promise<(OpsFanoutPlan&OpsSentAdmission)|void>;
  fanoutRecipients?(fanoutId:string,now:number):Promise<OpsFanoutRecipient[]|undefined>;
  /**
   * `read`: these entries come from a status read (ask-wait), not from the submit. A read's failure is kept as the
   * device's `check` only; it never replaces how the submit went.
   */
  recordFanout(fanoutId:string,change:OpsSentFanoutChange,at:number):Promise<void>;
}
interface BeginFanoutInput {
  fanoutId:string;
  question:string;
  endpointIds?:string[];
  phoneScope?:string;
  plan?:()=>OpsFanoutPlan;
  scheduledRetry?:true;
  access?:OpsSentAccess;
}
export interface OpsSentFanoutChange {devices?:OpsSentFanoutDevice[];skipped?:OpsSentFanoutSkip[];asked?:boolean;failure?:OpsSentFailure;read?:boolean;scheduledRetry?:true}
const HALL_RETRY_STARTED='OPS_HALL_RETRY_STARTED';
export interface PhoneRoomRequestOwner {scope:string;intent:string;local?:true}
type StoredRequest=OpsSentRequest&{voice?:{scope:string;endpointId:string;admission?:number};phoneRoom?:PhoneRoomRequestOwner;access?:OpsSentAccess};
type StoredFanout=OpsSentFanout&{phoneScope?:string;deliveryRecipients?:OpsFanoutRecipient[];access?:OpsSentAccess};
type Record=StoredRequest|StoredFanout;
type Row={id:string;nonce:Uint8Array;body:Uint8Array;tag:Uint8Array};
const voiceAdmission=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:undefined;
const rowId=(r:Record)=>r.kind==='request'?'r:'+r.requestId:'f:'+r.fanoutId;
/** A legacy row can attest only to the recipients that were recorded before this build. */
function originalFanoutRecipients(fanout:StoredFanout):OpsFanoutRecipient[]{
  return fanout.deliveryRecipients??fanout.devices
    .filter(device=>device.deviceId&&(!fanout.targets||fanout.targets.includes(device.endpointId)))
    .map(({endpointId,deviceId,displayName})=>({endpointId,deviceId,displayName}));
}

/** Key order never makes two equal rows differ: a receipt read back may list its fields in another order. */
const stableJson=(value:unknown):string=>Array.isArray(value)?`[${value.map(stableJson).join(',')}]`
  :value&&typeof value==='object'?`{${Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([k,v])=>JSON.stringify(k)+':'+stableJson(v)).join(',')}}`:JSON.stringify(value)??'null';
/**
 * Whether a later failed read adds anything. A sent request's 「없음」 read's time matters (the finisher counts from it;
 * `notFoundTimed`); a fan-out device's does not, since nothing reads it there. An unreachable read's time re-arms the
 * window's wait, so it is refreshed once that wait is over; any other repeat of the same failure is the same news, and
 * rewriting the row for it re-encrypts and fsyncs every 5 s.
 */
type CheckLike={code:string;outcome:string;at:number;message?:string;error?:string};
const sameCheck=(a:CheckLike|undefined,b:CheckLike,notFoundTimed=true)=>
  !!a&&a.code===b.code&&a.outcome===b.outcome&&a.message===b.message&&a.error===b.error
  &&(a.code==='OPS_REQUEST_NOT_FOUND'&&notFoundTimed?a.at===b.at:a.outcome!=='not-sent'||b.at-a.at<OPS_SENT_UNREACHED_HOLD_MS);
const hasFinalResult=(receipt:OpsRequestReceipt)=>receipt.state==='completed'||receipt.state==='failed';
/** Compare the receiver's revisions. A later network arrival can carry an older read of the same request. */
function acceptsReceipt(current:OpsRequestReceipt|undefined,incoming:OpsRequestReceipt):boolean{
  if(!current)return true;
  if(hasFinalResult(current))return incoming.state===current.state&&incoming.updatedAt>current.updatedAt;
  // A receiver can finish after reporting uncertainty, even if its wall clock was adjusted since the last reply.
  return hasFinalResult(incoming)||incoming.updatedAt>=current.updatedAt;
}
export const OPS_SENT_LEDGER_REUSED='이 요청 ID는 다른 작업에 이미 쓰였습니다. 보내지 않았습니다. 새 작업으로 보내세요.';

/** How long a failed key create keeps the next one away (like the Workroom turn store's failed key). */
const OPS_KEY_CREATE_RETRY_MS=60_000;
export class OpsSentLedger implements OpsSentLedgerPort {
  private file:string;
  private keys:PromptGuideKeyProvider;
  private keyPromise:Promise<Buffer>|null=null;
  private limits:OpsSentLedgerLimits;
  private now:()=>number;
  private keyCreateFailedAt=-Infinity;
  constructor(appDataDir:string,keyProvider?:PromptGuideKeyProvider,limits:Partial<OpsSentLedgerLimits>={},options:{now?:()=>number}={}){
    this.limits={...OPS_SENT_LEDGER_LIMITS,...limits};
    this.now=options.now??Date.now;
    const root=promptGuideDirectory(appDataDir,true)!;
    this.file=join(root,'ops-sent.v1.sqlite');
    // The first key is made by whichever write or read comes first, often the 15-second follow-up timer or the scheduled
    // 정기 업무보고, with nobody at the Mac: never a keychain window (see backgroundCreate).
    this.keys=keyProvider??createProductionPromptGuideKeyProvider({appDataDir:root,backgroundCreate:true,namespace:{
      keychainService:'com.portmanager.portmanager.ops-sent.v1',keychainAccount:'ops-sent-v1',
      dpapiFile:'ops-sent.v1.key.dpapi',dpapiEntropy:'agentstoz-ops-sent-v1'}});
  }
  private open(readOnly=false){
    if(existsSync(this.file)){const st=lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error('OPS_SENT_PATH_UNSAFE');}
    if(readOnly)return new Database(this.file,{readonly:true,strict:true});
    const db=new Database(this.file,{create:true,strict:true});
    if(process.platform!=='win32')chmodSync(this.file,0o600);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;');
    db.exec(`CREATE TABLE IF NOT EXISTS metadata(version INTEGER NOT NULL, verifier TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sent(id TEXT PRIMARY KEY,kind TEXT NOT NULL,device_id TEXT NOT NULL,settled INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,nonce BLOB NOT NULL,body BLOB NOT NULL,tag BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS sent_device ON sent(kind,device_id,created_at);
      CREATE INDEX IF NOT EXISTS sent_request_created ON sent(created_at DESC,id DESC) WHERE kind='request';`);
    return db;
  }
  private metadataVerifier(db:Database):string|undefined{
    // The NULL sentinel distinguishes orphaned rows from a new ledger in one SQLite read snapshot.
    const metas=db.query(`SELECT version,verifier FROM metadata
      UNION ALL SELECT NULL,NULL WHERE NOT EXISTS(SELECT 1 FROM metadata) AND EXISTS(SELECT 1 FROM sent)
      LIMIT 2`).all() as {version:number|null;verifier:string|null}[];
    const metadata=metas[0];
    if(metadata?.version===null)throw Error('OPS_SENT_METADATA_MISSING');
    if(metas.length>1||metadata&&metadata.version!==1)throw Error('OPS_SENT_SCHEMA_UNSUPPORTED');
    if(!metadata)return undefined;
    if(typeof metadata.verifier!=='string')throw Error('OPS_SENT_KEY_INVALID');
    return metadata.verifier;
  }
  private async key(db:Database){
    const initial=this.metadataVerifier(db);
    if(!this.keyPromise)this.keyPromise=(async()=>{
      let key=await this.keys.read();
      if(!key){
        if(initial!==undefined)throw Error('OPS_SENT_KEY_MISSING');
        if(this.metadataVerifier(db)===undefined){
          // A failed create waits a minute. A first write that failed leaves the file without a key, and the 15-second
          // follow-up timer's list() would otherwise try the create again at every tick (2026-12-06).
          if(this.now()-this.keyCreateFailedAt<OPS_KEY_CREATE_RETRY_MS)throw Error('OPS_SENT_KEY_UNAVAILABLE');
          try{key=await this.keys.create();}catch(error){this.keyCreateFailedAt=this.now();throw error;}
          this.keyCreateFailedAt=-Infinity;
        }else{
          // Another writer initialized after the first OS read. Only its stored key may unlock that verifier.
          key=await this.keys.read();
          if(!key)throw Error('OPS_SENT_KEY_MISSING');
        }
      }
      if(key.length!==32)throw Error('OPS_SENT_KEY_INVALID');return key;
    })().catch(e=>{this.keyPromise=null;throw e;});
    const key=await this.keyPromise;
    const verifier=createHash('sha256').update('agentstoz-ops-sent-v1\0').update(key).digest('hex');
    const verify=()=>{
      const current=this.metadataVerifier(db);
      if(current===undefined){
        if(initial!==undefined)throw Error('OPS_SENT_METADATA_MISSING');
        db.query('INSERT INTO metadata VALUES(1,?)').run(verifier);
      }else if(current!==verifier)throw Error('OPS_SENT_KEY_INVALID');
    };
    // A second opener can finish initializing while this one awaits the OS key. Serialize just the first verifier write.
    if(initial===undefined)db.transaction(verify).immediate();
    else verify();
    return key;
  }
  private decode(row:Row,key:Buffer):Record{
    const cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(row.nonce));cipher.setAAD(Buffer.from(row.id));cipher.setAuthTag(Buffer.from(row.tag));
    const plain=Buffer.concat([cipher.update(Buffer.from(row.body)),cipher.final()]);
    try{return JSON.parse(plain.toString('utf8'));}finally{plain.fill(0);}
  }
  private write(db:Database,key:Buffer,r:Record){
    const id=rowId(r),nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(Buffer.from(id));
    const plain=Buffer.from(JSON.stringify(r));
    try{
      const body=Buffer.concat([cipher.update(plain),cipher.final()]);
      db.query('INSERT OR REPLACE INTO sent VALUES(?,?,?,?,?,?,?,?,?)').run(id,r.kind,r.kind==='request'?r.deviceId:'',Number(opsSentSettled(r)),r.createdAt,r.updatedAt,nonce,body,cipher.getAuthTag());
    }finally{plain.fill(0);}
  }
  /** Drops rows past retention, then the oldest settled rows of a full kind. Unsettled rows stay until retention. */
  private prune(db:Database,kind:'request'|'fanout',now:number){
    db.query('DELETE FROM sent WHERE created_at<?').run(now-this.limits.retentionMs);
    const cap=kind==='request'?this.limits.maxRequests:this.limits.maxFanouts;
    const excess=(db.query('SELECT COUNT(*) AS n FROM sent WHERE kind=?').get(kind) as {n:number}).n-cap+1;
    if(excess>0)db.query('DELETE FROM sent WHERE id IN (SELECT id FROM sent WHERE kind=? AND settled=1 ORDER BY created_at,rowid LIMIT ?)').run(kind,excess);
    if((db.query('SELECT COUNT(*) AS n FROM sent WHERE kind=?').get(kind) as {n:number}).n>=cap)
      throw new OpsRequestError('OPS_REQUEST_LEDGER_FULL','결과를 아직 모르는 보낸 작업이 너무 많아 기록할 수 없습니다. 보내지 않았습니다. 「아젠투지 대화」에서 기존 작업을 확인하세요.');
  }
  private async change<T extends Record>(id:string,next:(prior:T|null,db:Database,key:Buffer)=>T|null):Promise<void>{
    const db=this.open();try{const key=await this.key(db);db.transaction(()=>{
      const row=db.query('SELECT * FROM sent WHERE id=?').get(id) as Row|null;
      const prior=row?this.decode(row,key) as T:null,value=next(prior,db,key);
      if(value&&JSON.stringify(value)!==JSON.stringify(prior))this.write(db,key,value);
    }).immediate();}finally{db.close();}
  }
  private async readRequest(requestId:string,now:number):Promise<StoredRequest|null>{
    if(!existsSync(this.file))return null;
    const db=this.open(true);try{
      const row=db.query("SELECT * FROM sent WHERE id=? AND kind='request' AND created_at>=?").get('r:'+requestId,now-this.limits.retentionMs) as Row|null;
      if(!row)return null;
      const request=this.decode(row,await this.key(db));
      return request.kind==='request'?request:null;
    }finally{db.close();}
  }
  async requestRecipient(requestId:string,now:number){
    const request=await this.readRequest(requestId,now);
    return request?{endpointId:request.endpointId,deviceId:request.deviceId}:null;
  }
  async voiceRequestRoute(requestId:string,scope:string,now:number){
    const request=await this.readRequest(requestId,now);
    return request?.voice?.scope===scope?{endpointId:request.voice.endpointId,deviceId:request.deviceId}:null;
  }
  async requestTerminalReceipt(requestId:string,deviceId:string,now:number,voiceScope?:string){
    const request=await this.readRequest(requestId,now);
    const receipt=request?.receipt;
    if(request?.deviceId!==deviceId||(voiceScope!==undefined&&request.voice?.scope!==voiceScope)||
      !receipt||receipt.requestId!==requestId||!hasFinalResult(receipt))return null;
    return normalizeOpsReceipt(receipt);
  }
  async phoneRoomRequests(requestIds:readonly string[],scope:string,now:number){
    if(!existsSync(this.file))return [];
    const db=this.open(true);
    try{
      const key=await this.key(db);
      const exact=db.query("SELECT * FROM sent WHERE id=? AND kind='request' AND created_at>=?");
      return requestIds.flatMap(id=>{
        const row=exact.get('r:'+id,now-this.limits.retentionMs) as Row|null;
        if(!row)return [];
        const record=this.decode(row,key);
        if(record.kind!=='request'||record.phoneRoom?.scope!==scope)return [];
        const {phoneRoom,voice:_,access:__,...request}=record;
        return [{request,local:phoneRoom.local===true,intent:phoneRoom.intent}];
      });
    }finally{db.close();}
  }
  private async readFanout(fanoutId:string,now:number):Promise<StoredFanout|null>{
    if(!existsSync(this.file))return null;
    const db=this.open(true);
    try{
      const row=db.query("SELECT * FROM sent WHERE id=? AND kind='fanout' AND created_at>=?")
        .get('f:'+fanoutId,now-this.limits.retentionMs) as Row|null;
      if(!row)return null;
      const record=this.decode(row,await this.key(db));
      return record.kind==='fanout'?record:null;
    }finally{db.close();}
  }
  async fanoutRecipients(fanoutId:string,now:number):Promise<OpsFanoutRecipient[]|undefined>{
    const record=await this.readFanout(fanoutId,now);
    return record?originalFanoutRecipients(record):undefined;
  }
  /** The background scheduler reads the one local, unscoped report by its stable ID. */
  async scheduledHallFanout(fanoutId:string,now:number):Promise<OpsSentFanout|null>{
    const record=await this.readFanout(fanoutId,now);
    if(!record||record.phoneScope!==undefined)return null;
    const {phoneScope:_,deliveryRecipients:__,access:___,...fanout}=record;
    return fanout;
  }
  /** The exact question is visible beyond the recent page only to the pairing that sent it. */
  async phoneRoomFanout(fanoutId:string,scope:string,now:number):Promise<OpsSentFanout|null>{
    const record=await this.readFanout(fanoutId,now);
    if(!record||record.phoneScope!==scope)return null;
    const {phoneScope:_,deliveryRecipients:__,access:___,...fanout}=record;
    return fanout;
  }
  /** Cold mobile recovery is explicit. Return only the newest original request ID of the current pairing. */
  async latestVoiceRequestId(scope:string,now:number):Promise<string|null>{
    if(!existsSync(this.file))return null;
    const db=this.open(true);try{
      const rows=db.query("SELECT id,created_at,nonce,body,tag FROM sent WHERE kind='request' AND created_at>=? ORDER BY created_at DESC,id DESC LIMIT ?")
        .iterate(now-this.limits.retentionMs,this.limits.maxRequests) as Iterable<Row&{created_at:number}>;
      let key:Buffer|undefined;
      let latest:{at:number;requestId:string;admission?:number}|undefined;
      let seenAdmissions:Set<number>|undefined;
      for(const row of rows){
        if(latest&&row.created_at<latest.at)break;
        key??=await this.key(db);
        const request=this.decode(row,key);
        if(request.kind!=='request'||request.voice?.scope!==scope)continue;
        const admission=voiceAdmission(request.voice.admission);
        if(latest){
          // Legacy records do not establish order within one millisecond. Their UUIDs and status updates cannot resolve it.
          if(admission===undefined||latest.admission===undefined)throw Error(OPS_VOICE_RECOVERY_AMBIGUOUS);
          seenAdmissions??=new Set([latest.admission]);
          if(seenAdmissions.has(admission))throw Error(OPS_VOICE_RECOVERY_AMBIGUOUS);
          seenAdmissions.add(admission);
          if(admission<latest.admission)continue;
        }
        latest={at:row.created_at,requestId:request.requestId,admission};
      }
      return latest?.requestId??null;
    }finally{db.close();}
  }
  async beginRequest(input:{requestId:string;endpointId:string;deviceId:string;displayName:string;text:string;voiceScope?:string;phoneRoom?:PhoneRoomRequestOwner;access?:OpsSentAccess;sentBy?:'ai'},at:number):Promise<OpsSentAdmission>{
    const {voiceScope,phoneRoom,access,sentBy,...request}=input;
    let admitted:OpsSentAccess|undefined=access;
    await this.change<StoredRequest>('r:'+input.requestId,(prior,db,key)=>{
      if(prior){
        // An ordinary task never becomes a question under its ID; a question's later sends keep its access.
        if(access&&!prior.access)throw new OpsRequestError('OPS_REQUEST_INVALID',OPS_SENT_MODE_CHANGED);
        admitted=prior.access;
        // A retry of the same request (same ID, same device, same text). The receiver refuses any other reuse anyway.
        if(prior.text!==input.text||prior.deviceId!==input.deviceId||voiceScope!==undefined&&prior.voice?.scope!==voiceScope
          ||phoneRoom!==undefined&&(prior.phoneRoom?.scope!==phoneRoom.scope||prior.phoneRoom.intent!==phoneRoom.intent||prior.phoneRoom.local!==phoneRoom.local))
          throw new OpsRequestError('OPS_REQUEST_INVALID',OPS_SENT_LEDGER_REUSED);
        // A new attempt: the last attempt's failure and a not-found read before it no longer describe it.
        const {failure:_,check:__,...kept}=prior;
        return {...kept,endpointId:input.endpointId,displayName:input.displayName,updatedAt:at};
      }
      this.prune(db,'request',at);
      const row={kind:'request' as const,...request,createdAt:at,updatedAt:at,...(access?{access}:{}),...(sentBy==='ai'?{sentBy}:{})};
      if(phoneRoom)return {...row,phoneRoom,...(!phoneRoom.local?{followUp:true as const}:{})};
      if(!voiceScope)return {...row,followUp:true};
      // The indexed timestamp query normally has no rows. Ties receive a stable, owner-local order in this write transaction.
      let admission=1;
      const ties=db.query("SELECT id,nonce,body,tag FROM sent WHERE kind='request' AND created_at=?").iterate(at) as Iterable<Row>;
      for(const tie of ties){
        const saved=this.decode(tie,key);
        if(saved.kind==='request'&&saved.voice?.scope===voiceScope)
          admission=Math.max(admission,(voiceAdmission(saved.voice.admission)??0)+1);
      }
      if(!Number.isSafeInteger(admission))throw Error('음성 요청의 접수 순서를 기록할 수 없습니다.');
      return {...row,voice:{scope:voiceScope,endpointId:request.endpointId,admission}};
    });
    return admitted?{access:admitted}:{};
  }
  async recordRequest(requestId:string,change:{receipt?:OpsRequestReceipt;failure?:OpsSentFailure;check?:OpsSentFailure},at:number,expectedDeviceId?:string){
    await this.change<OpsSentRequest>('r:'+requestId,prior=>{
      if(!prior||expectedDeviceId!==undefined&&prior.deviceId!==expectedDeviceId)return null;
      const next:OpsSentRequest={...prior};
      // A receipt is the receiver's word: it ends any doubt a failed read or submit left.
      if(change.receipt&&acceptsReceipt(prior.receipt,change.receipt)){next.receipt=change.receipt;delete next.check;}
      if(change.failure)next.failure=change.failure;
      if(change.check&&!sameCheck(prior.check,change.check))next.check=change.check;
      // Nothing new (the same receipt read again, the same failed read): the row is not rewritten (2026-11-08).
      if(stableJson(next)===stableJson(prior))return null;
      next.updatedAt=at;return next;
    });
  }
  async beginFanout(input:BeginFanoutInput,at:number):Promise<(OpsFanoutPlan&OpsSentAdmission)|undefined>{
    let plan:OpsFanoutPlan|undefined,access=input.access;
    await this.change<StoredFanout>('f:'+input.fanoutId,(prior,db)=>{
      // As for a request: an ordinary fan-out never becomes a question, and a question's re-asks keep its access.
      if(prior&&input.access&&!prior.access)throw new OpsRequestError('OPS_REQUEST_INVALID',OPS_SENT_MODE_CHANGED);
      if(prior)access=prior.access;
      if(input.scheduledRetry){
        if(!prior?.asked||prior.phoneScope!==undefined||prior.question!==input.question||prior.createdAt<at-this.limits.retentionMs)
          throw new OpsRequestError('OPS_REQUEST_TARGET','원래 정기 업무보고를 확인할 수 없어 다시 보내지 않았습니다.');
        const eligible=new Set(hallReportRetryEndpoints(prior));
        const selected=new Set(input.endpointIds?.filter(id=>eligible.has(id)));
        plan={recipients:originalFanoutRecipients(prior).filter(device=>selected.has(device.endpointId)),skipped:[]};
        if(!plan.recipients.length)return null;
        const attempted=new Set(plan.recipients.map(device=>device.endpointId));
        // If the host stops mid-send, the next tick only reads these IDs.
        const devices=prior.devices.map(device=>attempted.has(device.endpointId)
          ?{...device,error:{code:HALL_RETRY_STARTED,error:'같은 보고 요청의 접수를 확인하는 중입니다.',outcome:'unknown' as const}}
          :device);
        return {...prior,devices,updatedAt:at};
      }
      if(prior){
        if(prior.question!==input.question||input.phoneScope!==undefined&&prior.phoneScope!==undefined&&input.phoneScope!==prior.phoneScope)
          throw new OpsRequestError('OPS_REQUEST_INVALID',OPS_SENT_LEDGER_REUSED);
        if(input.plan){
          const recipients=originalFanoutRecipients(prior);
          if((!prior.deliveryRecipients&&!recipients.length)||prior.createdAt<at-this.limits.retentionMs)
            throw new OpsRequestError('OPS_REQUEST_TARGET','처음 보낸 기기를 확인할 수 없어 다시 보내지 않았습니다.');
          if(input.endpointIds?.some(endpointId=>![...recipients,...prior.skipped].some(device=>device.endpointId===endpointId)))
            throw new OpsRequestError('OPS_REQUEST_TARGET','처음 보낸 기기만 다시 선택하세요. 보내지 않았습니다.');
          plan={recipients,skipped:prior.skipped};
        }
        const {failure:_,...kept}=prior;
        return {...kept,...(plan?{deliveryRecipients:plan.recipients}:{}),updatedAt:at};
      }
      plan=input.plan?.();
      this.prune(db,'fanout',at);
      return {kind:'fanout',fanoutId:input.fanoutId,question:input.question,createdAt:at,updatedAt:at,devices:[],skipped:plan?.skipped??[],
        ...(input.endpointIds?{targets:[...input.endpointIds]}:{}),...(input.phoneScope?{phoneScope:input.phoneScope}:{}),
        ...(plan?{deliveryRecipients:plan.recipients}:{}),...(input.access?{access:input.access}:{})};
    });
    return plan&&access?{...plan,access}:plan;
  }
  async recordFanout(fanoutId:string,change:OpsSentFanoutChange,at:number){
    await this.change<StoredFanout>('f:'+fanoutId,prior=>{
      if(!prior)return null;
      const byEndpoint=new Map(prior.devices.map(d=>[d.endpointId,d]));
      for(const device of change.devices??[]){
        const old=byEndpoint.get(device.endpointId);
        const names={displayName:device.displayName||old?.displayName||'',deviceId:device.deviceId||old?.deviceId||''};
        if(change.read){
          // A read answers with the receiver's receipt, or says only that this read did not answer. It never decides
          // how the submit went: an unknown submit stays unknown (and keeps being read) until a receipt comes back.
          if(device.receipt){
            if(!acceptsReceipt(old?.receipt,device.receipt))continue;
            const {check:_,error:__,...kept}=old??{endpointId:device.endpointId,requestId:device.requestId,...names};
            byEndpoint.set(device.endpointId,{...kept,...names,receipt:device.receipt});
          }else if(old&&device.error&&!sameCheck(old.check,{...device.error,at},false))byEndpoint.set(device.endpointId,{...old,check:{...device.error,at}});
          // An endpoint this fan-out never asked gains nothing from a failed read.
          continue;
        }
        // The submit's own answer. A failed resubmit never erases the receipt a device already gave.
        // A refusal before a retry was sent cannot decide whether an earlier submission ran.
        if(old?.error?.outcome==='unknown'&&device.error?.outcome==='not-sent'&&
          !(change.scheduledRetry&&old.error.code===HALL_RETRY_STARTED))continue;
        const {check:_,receipt:incoming,...fresh}=device;
        const receipt=incoming&&acceptsReceipt(old?.receipt,incoming)?incoming:old?.receipt;
        byEndpoint.set(device.endpointId,{...fresh,...names,...(receipt?{receipt}:{})});
      }
      const next:StoredFanout={...prior,devices:[...byEndpoint.values()]};
      // Skipped devices merge by endpoint, so asking one device again under the same fanoutId keeps the others'
      // reasons; a device that now has its own entry is no longer 「묻지 않은 기기」.
      if(change.skipped){const skipped=new Map(prior.skipped.map(s=>[s.endpointId,s]));for(const s of change.skipped)skipped.set(s.endpointId,s);
        next.skipped=[...skipped.values()];}
      next.skipped=next.skipped.filter(s=>!byEndpoint.has(s.endpointId));
      if(change.asked)next.asked=true;
      if(change.failure)next.failure=change.failure;
      if(stableJson(next)===stableJson(prior))return null;
      next.updatedAt=at;return next;
    });
  }
  /** Newest first. With a device, only that device's requests; fan-outs are the 전체방's and come without one. */
  /** `since` (the sidecar's follow-up only): rows created at or after it, so a day's rows are decrypted, not 200 every 15 s. */
  async list(input:{deviceId?:string;limit?:number;kind?:'request'|'fanout';since?:number}={}):Promise<OpsSentLedgerPage&{more?:true}>{
    if(!existsSync(this.file))return {requests:[],fanouts:[]};
    const limit=Math.max(1,Math.min(200,input.limit??100)),fanoutLimit=Math.min(limit,50),since=input.since??0;
    const db=this.open();try{const key=await this.key(db);
      // One row past the page says whether older rows exist.
      const requests=(input.kind==='fanout'?[]:input.deviceId===undefined
        ?db.query("SELECT * FROM sent WHERE kind='request' AND created_at>=? ORDER BY created_at DESC,rowid DESC LIMIT ?").all(since,limit+1)
        :db.query("SELECT * FROM sent WHERE kind='request' AND device_id=? AND created_at>=? ORDER BY created_at DESC,rowid DESC LIMIT ?").all(input.deviceId,since,limit+1)) as Row[];
      const fanouts=input.deviceId===undefined&&input.kind!=='request'?db.query("SELECT * FROM sent WHERE kind='fanout' AND created_at>=? ORDER BY created_at DESC,rowid DESC LIMIT ?").all(since,fanoutLimit+1) as Row[]:[];
      const more=requests.length>limit||fanouts.length>fanoutLimit;
      return {requests:requests.slice(0,limit).map(r=>{
        const {voice,phoneRoom:_,access:__,...request}=this.decode(r,key) as StoredRequest;
        // Older phone voice rows also keep their original pairing. The unscoped Rooms finisher cannot resubmit them.
        if(voice)delete request.followUp;
        return request;
      }),fanouts:fanouts.slice(0,fanoutLimit).map(r=>{
        const {phoneScope:_,deliveryRecipients:__,access:___,...fanout}=this.decode(r,key) as StoredFanout;
        return fanout;
      }),
        ...(more?{more:true as const}:{})};
    }finally{db.close();}
  }
  /**
   * The `ops-ledger` answer of the window's local route: `list`, as summaries when asked, kept within the proxy's
   * budget (newest rows first; fan-outs may take up to half, requests the rest). `more` says older rows were left out.
   */
  page(query?:OpsSentLedgerQuery&{rev?:undefined},budget?:number):Promise<OpsSentLedgerFullPage>;
  page(query:OpsSentLedgerQuery,budget?:number):Promise<OpsSentLedgerFullPage|OpsSentLedgerUnchanged>;
  async page(query:OpsSentLedgerQuery={},budget=OPS_SENT_PAGE_BUDGET_BYTES):Promise<OpsSentLedgerFullPage|OpsSentLedgerUnchanged>{
    // Every write gives a row a fresh nonce, so the IDs and nonces of the rows this page would hold name its content.
    // The rev is read before the rows: a write in between gives a page newer than its rev, so the next read is whole.
    const rev=await this.revision(query,budget);
    if(query.rev===rev)return {unchanged:true,rev};
    return {...await this.budgeted(query,budget),rev};
  }
  private async revision(query:OpsSentLedgerQuery,budget:number):Promise<string>{
    const hash=createHash('sha256').update(stableJson({requestProjection:2,deviceId:query.deviceId??null,limit:query.limit??null,kind:query.kind??null,summary:query.summary===true,budget}));
    if(!existsSync(this.file))return hash.digest('hex');
    const limit=Math.max(1,Math.min(200,query.limit??100)),fanoutLimit=Math.min(limit,50);
    const db=this.open();try{
      const ids=[...(query.kind==='fanout'?[]:query.deviceId===undefined
        ?db.query("SELECT id,nonce FROM sent WHERE kind='request' ORDER BY created_at DESC,rowid DESC LIMIT ?").all(limit+1)
        :db.query("SELECT id,nonce FROM sent WHERE kind='request' AND device_id=? ORDER BY created_at DESC,rowid DESC LIMIT ?").all(query.deviceId,limit+1)),
        ...(query.deviceId===undefined&&query.kind!=='request'?db.query("SELECT id,nonce FROM sent WHERE kind='fanout' ORDER BY created_at DESC,rowid DESC LIMIT ?").all(fanoutLimit+1):[])] as {id:string;nonce:Uint8Array}[];
      for(const row of ids)hash.update('\0'+row.id+'\0').update(Buffer.from(row.nonce));
      return hash.digest('hex');
    }finally{db.close();}
  }
  private async budgeted(query:OpsSentLedgerQuery,budget:number):Promise<OpsSentLedgerPage&{more?:true}>{
    const page=await this.list(query);
    const shape=<T extends OpsSentRequest|OpsSentFanout>(rows:T[])=>query.summary?rows.map(opsSentSummary):rows;
    const fanouts=opsSentWithinBudget(shape(page.fanouts),page.requests.length?Math.floor(budget/2):budget);
    const requests=opsSentWithinBudget(shape(page.requests),budget-fanouts.used);
    return {requests:requests.rows,fanouts:fanouts.rows,...(page.more||requests.cut||fanouts.cut?{more:true as const}:{})};
  }
}

export type OpsSentLedgerFullPage=OpsSentLedgerPage&{more?:true;rev:string};
/** The answer to a read whose `rev` still names the rows: nothing was decrypted or sent again. */
export interface OpsSentLedgerUnchanged {unchanged:true;rev:string}
/**
 * The `ops-ledger` control operation's input. `kind` reads one kind only (a device's requests, or the 전체방's
 * fan-outs); `summary` cuts every text to a preview for the room list, which needs only counts, names and phases.
 */
export interface OpsSentLedgerQuery {deviceId?:string;limit?:number;kind?:'request'|'fanout';summary?:true;
  /** The `rev` of the page the window already shows: an unchanged page is answered `{unchanged:true}`, nothing decrypted. */
  rev?:string}
export function opsSentLedgerQuery(value:unknown):OpsSentLedgerQuery{
  const v=value as {[key:string]:unknown}|null;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['operation','deviceId','limit','kind','summary','rev'].includes(k)))
    throw new OpsRequestError('OPS_REQUEST_INVALID','보낸 기록 조회를 확인하세요.');
  if(v.deviceId!==undefined&&(typeof v.deviceId!=='string'||!v.deviceId||v.deviceId.length>200||/[\x00-\x1f\x7f]/.test(v.deviceId)))
    throw new OpsRequestError('OPS_REQUEST_INVALID','기기를 다시 고르세요.');
  if(v.limit!==undefined&&(!Number.isSafeInteger(v.limit)||(v.limit as number)<1||(v.limit as number)>200))
    throw new OpsRequestError('OPS_REQUEST_INVALID','보낸 기록 조회 개수를 확인하세요.');
  // A fan-out belongs to 전체방, never to one device's room.
  if(v.kind!==undefined&&(v.kind!=='request'&&v.kind!=='fanout'||v.kind==='fanout'&&v.deviceId!==undefined))
    throw new OpsRequestError('OPS_REQUEST_INVALID','보낸 기록 종류를 확인하세요.');
  if(v.summary!==undefined&&v.summary!==true)throw new OpsRequestError('OPS_REQUEST_INVALID','보낸 기록 요약 조회를 확인하세요.');
  if(v.rev!==undefined&&(typeof v.rev!=='string'||!/^[0-9a-f]{64}$/.test(v.rev)))throw new OpsRequestError('OPS_REQUEST_INVALID','보낸 기록 조회를 확인하세요.');
  return {...(v.deviceId!==undefined?{deviceId:v.deviceId as string}:{}),...(v.limit!==undefined?{limit:v.limit as number}:{}),
    ...(v.kind!==undefined?{kind:v.kind as 'request'|'fanout'}:{}),...(v.summary===true?{summary:true as const}:{}),...(v.rev!==undefined?{rev:v.rev as string}:{})};
}

/**
 * The window's page goes through the app's local proxy, which refuses a body over 1 MiB
 * (src-tauri/src/lib.rs REMOTE_CONTROL_MANAGEMENT_RESPONSE_MAX_BYTES). A full row may carry 10 KB of task text, an
 * 8 KB result and 2 KB of evidence, a fan-out that for each of 8 devices, so 200 rows could pass 1 MiB and the window
 * would fail on every read from then on. A page keeps the newest rows that fit this budget and says `more`.
 */
export const OPS_SENT_PAGE_BUDGET_BYTES=800_000;
/**
 * A summary row's task text or question is cut to this many characters, and every other text (result, evidence,
 * messages) to the second: the room list shows none of them, and 200 requests plus 50 eight-device fan-outs must fit.
 */
export const OPS_SENT_SUMMARY_CHARS=80,OPS_SENT_SUMMARY_DETAIL_CHARS=40;
const utf8Bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value),'utf8');
const preview=(value:string,max=OPS_SENT_SUMMARY_DETAIL_CHARS)=>{const chars=Array.from(value.trim());return chars.length<=max?value.trim():chars.slice(0,max-1).join('')+'…';};
const previewOf=<T extends object>(value:T,keys:readonly (keyof T&string)[]):T=>{
  const out={...value} as {[key:string]:unknown};for(const key of keys)if(typeof out[key]==='string')out[key]=preview(out[key] as string);return out as T;
};
const RECEIPT_TEXTS=['result','evidence','message'] as const;
/** The same row with every text cut to a preview. Phases, IDs and times are untouched, so counts and labels read the same. */
export function opsSentSummary<T extends OpsSentRequest|OpsSentFanout>(row:T):T{
  if(row.kind==='request'){
    const r=row as OpsSentRequest;
    return {...r,text:preview(r.text,OPS_SENT_SUMMARY_CHARS),...(r.receipt?{receipt:previewOf(r.receipt,RECEIPT_TEXTS)}:{}),
      ...(r.failure?{failure:previewOf(r.failure,['message'])}:{}),...(r.check?{check:previewOf(r.check,['message'])}:{})} as T;
  }
  const f=row as OpsSentFanout;
  return {...f,question:preview(f.question,OPS_SENT_SUMMARY_CHARS),...(f.failure?{failure:previewOf(f.failure,['message'])}:{}),
    skipped:f.skipped.map(s=>previewOf(s,['message'])),
    devices:f.devices.map(d=>({...d,...(d.receipt?{receipt:previewOf(d.receipt,RECEIPT_TEXTS)}:{}),...(d.error?{error:previewOf(d.error,['error'])}:{}),
      ...(d.check?{check:previewOf(d.check,['error'])}:{})}))} as T;
}
/** The newest rows (the list is newest first) that fit `budget` bytes of JSON; the newest row always fits. */
export function opsSentWithinBudget<T>(rows:readonly T[],budget:number):{rows:T[];cut:boolean;used:number}{
  let used=0;const kept:T[]=[];
  for(const row of rows){const size=utf8Bytes(row)+1;if(kept.length&&used+size>budget)return {rows:kept,cut:true,used};used+=size;kept.push(row);}
  return {rows:kept,cut:false,used};
}
