import {Database,constants as sqlite} from 'bun:sqlite';
import {chmodSync,closeSync,existsSync,lstatSync,mkdirSync,openSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {BEEPER_MAX_PENDING,BEEPER_MAX_RECORDS,BeeperError,type BeeperState} from './beeperProtocol';
import type {VoiceCallRecord} from './voiceCallProtocol';

/** Host-only metadata. Question/answer text, credentials, audio and terminal output are never persisted. */
export interface BeeperBinding {targetId:string;sessionId:string;generation:string;inputRevision:number;questionHash:string}
export function sameBeeperBinding(a:BeeperBinding,b:BeeperBinding){return a.targetId===b.targetId&&a.sessionId===b.sessionId&&a.generation===b.generation&&a.inputRevision===b.inputRevision&&a.questionHash===b.questionHash;}
export interface BeeperRecord {
  id:string;occurrenceId:string;binding:BeeperBinding;revision:number;state:BeeperState;
  createdAt:number;expiresAt:number;responseId:string|null;responseOwner:string|null;responseDigest:string|null;
}
export class BeeperStore {
  private db:Database;
  constructor(directory:string){
    const dir=join(directory,'beeper');mkdirSync(dir,{recursive:true,mode:0o700});
    const owner=process.platform==='win32'?undefined:process.getuid?.(),st=lstatSync(dir);
    if(!st.isDirectory()||st.isSymbolicLink()||owner!==undefined&&st.uid!==owner)throw new BeeperError('BEEPER_STORAGE_UNSAFE');
    if(owner!==undefined)chmodSync(dir,0o700);
    const file=join(realpathSync(dir),'attention-v1.sqlite');
    if(!existsSync(file))try{closeSync(openSync(file,'wx',0o600));}catch(e:any){if(e.code!=='EEXIST')throw e;}
    const before=lstatSync(file);
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||owner!==undefined&&before.uid!==owner)throw new BeeperError('BEEPER_STORAGE_UNSAFE');
    if(owner!==undefined)chmodSync(file,0o600);
    this.db=new Database(file,sqlite.SQLITE_OPEN_READWRITE|sqlite.SQLITE_OPEN_NOFOLLOW);
    try{
      const after=lstatSync(file);if(before.dev!==after.dev||before.ino!==after.ino)throw new BeeperError('BEEPER_STORAGE_UNSAFE');
      this.db.exec('PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL;');
      if((this.db.query('PRAGMA user_version').get() as {user_version:number}).user_version>1)throw new BeeperError('BEEPER_SCHEMA_UNSUPPORTED');
      this.db.exec(`CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY,occurrence_id TEXT NOT NULL UNIQUE,state TEXT NOT NULL,expires_at INTEGER NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS replies(response_id TEXT PRIMARY KEY,question_id TEXT NOT NULL UNIQUE,owner TEXT NOT NULL,digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY,state TEXT NOT NULL,body TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS one_live_call ON calls((1)) WHERE state!='ended';
        PRAGMA user_version=1;`);
    }catch(e){this.db.close();throw e;}
  }
  close(){this.db.close();}
  private parse(body:string):BeeperRecord {
    if(body.length>8192)throw new BeeperError('BEEPER_RECORD_UNREADABLE');
    const r=JSON.parse(body) as BeeperRecord;
    if(!r||typeof r.id!=='string'||typeof r.occurrenceId!=='string'||!r.binding||typeof r.binding.targetId!=='string'||typeof r.binding.sessionId!=='string'||typeof r.binding.generation!=='string'||!Number.isSafeInteger(r.binding.inputRevision)||!/^([a-f0-9]{64})$/.test(r.binding.questionHash)||!Number.isSafeInteger(r.revision)||!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||!['pending','dispatching','input-sent','resolved','superseded','expired','cancelled','unknown'].includes(r.state))throw new BeeperError('BEEPER_RECORD_UNREADABLE');return r;
  }
  private decode(row:unknown):BeeperRecord|null{return row?this.parse((row as {body:string}).body):null;}
  get(id:string){return this.decode(this.db.query('SELECT body FROM questions WHERE id=?').get(id));}
  occurrence(id:string){return this.decode(this.db.query('SELECT body FROM questions WHERE occurrence_id=?').get(id));}
  reply(id:string){return this.db.query('SELECT question_id,owner,digest FROM replies WHERE response_id=?').get(id) as {question_id:string;owner:string;digest:string}|null;}
  list(limit=32,offset=0):BeeperRecord[]{
    if(!Number.isInteger(limit)||limit<1||limit>64||!Number.isInteger(offset)||offset<0)throw new BeeperError('BEEPER_INVALID');
    return (this.db.query('SELECT body FROM questions ORDER BY rowid DESC LIMIT ? OFFSET ?').all(limit,offset) as {body:string}[]).map(r=>this.parse(r.body));
  }
  uncertain(limit=24):BeeperRecord[]{return (this.db.query("SELECT body FROM questions WHERE state IN ('dispatching','unknown') ORDER BY rowid DESC LIMIT ?").all(Math.min(24,Math.max(1,limit))) as {body:string}[]).map(r=>this.parse(r.body));}
  pending():BeeperRecord[]{return (this.db.query("SELECT body FROM questions WHERE state='pending' LIMIT ?").all(BEEPER_MAX_PENDING) as {body:string}[]).map(r=>this.parse(r.body));}
  reconcilable():BeeperRecord[]{return (this.db.query("SELECT body FROM questions WHERE state IN ('pending','input-sent') LIMIT ?").all(BEEPER_MAX_PENDING) as {body:string}[]).map(r=>this.parse(r.body));}
  private save(r:BeeperRecord){this.db.query('UPDATE questions SET state=?,expires_at=?,body=? WHERE id=?').run(r.state,r.expiresAt,JSON.stringify(r),r.id);return r;}
  create(record:BeeperRecord){
    return this.db.transaction(()=>{
      const same=this.occurrence(record.occurrenceId);if(same){if(!sameBeeperBinding(same.binding,record.binding))throw new BeeperError('BEEPER_OCCURRENCE_CONFLICT');return same;}
      if((this.db.query('SELECT count(*) AS n FROM questions').get() as {n:number}).n>=BEEPER_MAX_RECORDS)throw new BeeperError('BEEPER_STORAGE_FULL');
      const count=this.db.query("SELECT count(*) AS n FROM questions WHERE state IN ('pending','dispatching','input-sent','unknown')").get() as {n:number};
      if(count.n>=BEEPER_MAX_PENDING)throw new BeeperError('BEEPER_QUEUE_FULL');
      this.db.query('INSERT INTO questions VALUES(?,?,?,?,?)').run(record.id,record.occurrenceId,record.state,record.expiresAt,JSON.stringify(record));return record;
    }).immediate();
  }
  /** One durable winner across two devices/processes; commit before any input effect. */
  claim(id:string,revision:number,responseId:string,owner:string,digest:string,now:number){
    return this.db.transaction(()=>{
      const previous=this.reply(responseId);
      if(previous){if(previous.question_id!==id||previous.owner!==owner||previous.digest!==digest)throw new BeeperError('BEEPER_RESPONSE_CONFLICT');return {record:this.get(id)!,duplicate:true};}
      const r=this.get(id);if(!r)throw new BeeperError('BEEPER_NOT_FOUND');
      if(r.state!=='pending')throw new BeeperError('BEEPER_ALREADY_HANDLED');
      if(r.revision!==revision)throw new BeeperError('BEEPER_STALE');
      if(r.expiresAt<=now){this.save({...r,state:'expired',revision:r.revision+1});return {record:this.get(id)!,duplicate:false};}
      this.db.query('INSERT INTO replies VALUES(?,?,?,?)').run(responseId,id,owner,digest);
      return {record:this.save({...r,state:'dispatching',revision:r.revision+1,responseId,responseOwner:owner,responseDigest:digest}),duplicate:false};
    }).immediate();
  }
  transition(id:string,expected:BeeperState,next:BeeperState){
    return this.db.transaction(()=>{const r=this.get(id);if(!r)throw new BeeperError('BEEPER_NOT_FOUND');if(r.state!==expected)return r;return this.save({...r,state:next,revision:r.revision+1});}).immediate();
  }
  /** Called once by the exclusive host at startup, never merely by opening a read connection. */
  recoverInterrupted(){
    return this.db.transaction(()=>{
      const rows=this.db.query("SELECT body FROM questions WHERE state='dispatching'").all() as {body:string}[];
      for(const row of rows){const r=this.parse(row.body);this.save({...r,state:'unknown',revision:r.revision+1});}return rows.length;
    }).immediate();
  }
  call(id:string):VoiceCallRecord|null {const row=this.db.query('SELECT body FROM calls WHERE id=?').get(id) as {body:string}|null;return row?JSON.parse(row.body):null;}
  createCall(call:VoiceCallRecord,validate:()=>void){
    return this.db.transaction(()=>{
      validate();const old=this.call(call.invitation.callId);
      if(old){if(JSON.stringify(old.invitation)!==JSON.stringify(call.invitation))throw new BeeperError('CALL_ID_CONFLICT');return old;}
      if((this.db.query('SELECT count(*) AS n FROM calls').get() as {n:number}).n>=BEEPER_MAX_RECORDS)throw new BeeperError('CALL_STORAGE_FULL');
      if(this.db.query("SELECT id FROM calls WHERE state!='ended' LIMIT 1").get())throw new BeeperError('CALL_BUSY');
      this.db.query('INSERT INTO calls VALUES(?,?,?)').run(call.invitation.callId,call.state,JSON.stringify(call));return call;
    }).immediate();
  }
  updateCall(id:string,revision:number,update:(call:VoiceCallRecord)=>VoiceCallRecord){
    return this.db.transaction(()=>{
      const call=this.call(id);if(!call)throw new BeeperError('CALL_NOT_FOUND');
      if(call.revision!==revision)throw new BeeperError('CALL_STALE');
      const next=update(call);this.db.query('UPDATE calls SET state=?,body=? WHERE id=?').run(next.state,JSON.stringify(next),id);return next;
    }).immediate();
  }
  recoverCalls(now:number){
    return this.db.transaction(()=>{
      const rows=this.db.query("SELECT body FROM calls WHERE state!='ended'").all() as {body:string}[];
      for(const row of rows){const call=JSON.parse(row.body) as VoiceCallRecord;this.db.query('UPDATE calls SET state=?,body=? WHERE id=?').run('ended',JSON.stringify({...call,state:'ended',ended:call.state==='ringing'&&call.invitation.expiresAt<=now?'expired':'interrupted',revision:call.revision+1}),call.invitation.callId);}return rows.length;
    }).immediate();
  }
}
