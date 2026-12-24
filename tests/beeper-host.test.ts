import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,symlinkSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BeeperStore,type BeeperBinding} from '../src/beeperStore';
import {BeeperHost,BeeperNotWritten,beeperDigest,type BeeperAdapter} from '../src/beeperHost';
import {BEEPER_PROTOCOL,normalizeBeeperReply} from '../src/beeperProtocol';
import {Database} from 'bun:sqlite';
const dirs:string[]=[],stores:BeeperStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'beeper-'));dirs.push(dir);
  const store=new BeeperStore(dir);stores.push(store);
  let now=1000,allowed=true,writes=0;
  const binding:BeeperBinding={targetId:'project_01',sessionId:'session_01',generation:'generation_01',inputRevision:3,questionHash:beeperDigest('question')};
  let current:BeeperBinding|null={...binding};
  const authority={owner:'device_01',validate:()=>{if(!allowed)throw Error('revoked');}};
  const adapter:BeeperAdapter={snapshot:async()=>current,dispatch:async(_b,_a,_r,fence)=>{fence(current!);writes++;return 'input-sent';}};
  const host=new BeeperHost(store,adapter,()=>now),question=host.publish('occurrence_01',binding,10_000);
  const reply={protocolVersion:BEEPER_PROTOCOL,attentionRequestId:question.id,expectedRevision:1,responseId:'response_01',answer:{kind:'text',text:'테스트 답변'}};
  return {dir,store,host,question,reply,authority,adapter,binding,setNow:(n:number)=>now=n,setCurrent:(b:BeeperBinding|null)=>current=b,revoke:()=>allowed=false,writes:()=>writes};
}
describe('Beeper question identity and durable reply',()=>{
  test('receive/open does not input; answering once is input-sent, not resolved',async()=>{
    const f=fixture();expect((await f.host.inspect(f.question.id,f.authority)).state).toBe('pending');expect(f.writes()).toBe(0);
    expect((await f.host.reply(f.reply,f.authority)).state).toBe('input-sent');expect(f.writes()).toBe(1);
    expect((await f.host.reply(f.reply,f.authority)).state).toBe('input-sent');expect(f.writes()).toBe(1);
  });
  test('two phones racing the same question produce one input',async()=>{
    const f=fixture();const results=await Promise.allSettled([f.host.reply(f.reply,f.authority),f.host.reply({...f.reply,responseId:'response_02'}, {...f.authority,owner:'device_02'})]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(f.writes()).toBe(1);
  });
  test('another owner cannot obtain a duplicate receipt by guessing responseId',async()=>{
    const f=fixture();await f.host.reply(f.reply,f.authority);
    await expect(f.host.reply(f.reply,{...f.authority,owner:'device_02'})).rejects.toThrow('BEEPER_RESPONSE_CONFLICT');
    await expect(f.host.reply({...f.reply,answer:{kind:'text',text:'변경된 답'}},f.authority)).rejects.toThrow('BEEPER_RESPONSE_CONFLICT');expect(f.writes()).toBe(1);
  });
  for(const [field,value] of [['sessionId','session_02'],['generation','generation_02'],['targetId','project_02'],['inputRevision',4],['questionHash',beeperDigest('new question')]] as const){
    test(`late reply after ${field} changes never reaches new question`,async()=>{
      const f=fixture();f.setCurrent({...f.binding,[field]:value});await expect(f.host.reply(f.reply,f.authority)).rejects.toThrow('BEEPER_STALE');expect(f.writes()).toBe(0);expect(f.store.get(f.question.id)?.state).toBe('superseded');
    });
  }
  test('revision and expiry reject before dispatch',async()=>{
    const f=fixture();await expect(f.host.reply({...f.reply,expectedRevision:2},f.authority)).rejects.toThrow('BEEPER_STALE');f.setNow(11_000);
    expect((await f.host.reply(f.reply,f.authority)).state).toBe('expired');expect(f.writes()).toBe(0);
  });
  test('revocation during asynchronous snapshot prevents admission',async()=>{
    const f=fixture();f.adapter.snapshot=async()=>{f.revoke();return f.binding;};await expect(f.host.reply(f.reply,f.authority)).rejects.toThrow('revoked');expect(f.store.get(f.question.id)?.state).toBe('pending');expect(f.writes()).toBe(0);
  });
  test('changed prompt at the final write fence is known not written',async()=>{
    const f=fixture();f.adapter.dispatch=async(_b,_a,_r,fence)=>{fence({...f.binding,inputRevision:4});return 'input-sent';};
    expect((await f.host.reply(f.reply,f.authority)).state).toBe('superseded');expect(f.writes()).toBe(0);
  });
  test('uncertain effect stays unknown and a new response cannot replay it',async()=>{
    const f=fixture();let effects=0;f.adapter.dispatch=async(_b,_a,_r,fence)=>{fence(f.binding);effects++;throw Error('lost receipt');};
    expect((await f.host.reply(f.reply,f.authority)).state).toBe('unknown');await f.host.reply(f.reply,f.authority);
    await expect(f.host.reply({...f.reply,responseId:'response_02'},f.authority)).rejects.toThrow('BEEPER_ALREADY_HANDLED');expect(effects).toBe(1);
  });
  test('startup recovers dispatching as unknown, without invoking adapter',async()=>{
    const f=fixture();f.store.claim(f.question.id,1,'response_01','device_01',beeperDigest([f.question.id,1,f.reply.answer]),1000);
    const second=new BeeperStore(f.dir);stores.push(second);expect(second.get(f.question.id)?.state).toBe('dispatching');expect(second.recoverInterrupted()).toBe(1);
    const host=new BeeperHost(second,f.adapter);expect((await host.reply(f.reply,f.authority)).state).toBe('unknown');expect(f.writes()).toBe(0);
  });
  test('stale local list inspection cannot reset an already claimed response',async()=>{
    const f=fixture();let release!:(binding:BeeperBinding|null)=>void;f.adapter.snapshot=()=>new Promise(resolve=>release=resolve);
    const reading=f.host.inspect(f.question.id,f.authority);
    f.store.claim(f.question.id,1,'response_01','device_01','digest',1000);release(null);
    expect((await reading).state).toBe('dispatching');
  });
  test('SQLite CAS also excludes a second store connection',()=>{
    const f=fixture(),second=new BeeperStore(f.dir);stores.push(second);
    f.store.claim(f.question.id,1,'response_01','device_01','digest1',1000);
    expect(()=>second.claim(f.question.id,1,'response_02','device_02','digest2',1000)).toThrow('BEEPER_ALREADY_HANDLED');
  });
  test('question and answer text never enter the metadata database',async()=>{
    const f=fixture();await f.host.reply(f.reply,f.authority);const bytes=readFileSync(join(f.dir,'beeper/attention-v1.sqlite'));
    expect(bytes.includes(Buffer.from('테스트 답변'))).toBe(false);expect(bytes.includes(Buffer.from('question'))).toBe(true); // column names only
  });
  test('same occurrence cannot be rebound to a new target',()=>{
    const f=fixture();expect(f.host.publish('occurrence_01',f.binding).id).toBe(f.question.id);
    expect(()=>f.host.publish('occurrence_01',{...f.binding,targetId:'project_02'})).toThrow('BEEPER_OCCURRENCE_CONFLICT');
  });
  test('a false success without the final fence remains unknown',async()=>{
    const f=fixture();f.adapter.dispatch=async()=> 'input-sent';expect((await f.host.reply(f.reply,f.authority)).state).toBe('unknown');
  });
  test('no-write failure retains a terminal receipt and never invites automatic replay',async()=>{
    const f=fixture();f.adapter.dispatch=async()=>{throw new BeeperNotWritten('BEEPER_STALE');};expect((await f.host.reply(f.reply,f.authority)).state).toBe('superseded');expect((await f.host.reply(f.reply,f.authority)).state).toBe('superseded');expect(f.writes()).toBe(0);
  });
  test('storage refuses symlinks and unknown schema versions',()=>{
    const dir=mkdtempSync(join(tmpdir(),'beeper-unsafe-'));dirs.push(dir);mkdirSync(join(dir,'other'));symlinkSync(join(dir,'other'),join(dir,'beeper'));expect(()=>new BeeperStore(dir)).toThrow('BEEPER_STORAGE_UNSAFE');
    const f=fixture(),database=new Database(join(f.dir,'beeper/attention-v1.sqlite'));database.exec('PRAGMA user_version=99');database.close();expect(()=>new BeeperStore(f.dir)).toThrow('BEEPER_SCHEMA_UNSUPPORTED');
  });
});
test('strict replies reject unknown keys, terminal escapes and oversized UTF8',()=>{
  const f=fixture();for(const value of [{...f.reply,path:'/tmp'},{...f.reply,answer:{kind:'text',text:'\x1b[200~x'}},{...f.reply,answer:{kind:'text',text:'가'.repeat(700)}},{...f.reply,answer:{kind:'option',optionId:'__proto__'}},{...f.reply,protocolVersion:'v2'}])expect(()=>normalizeBeeperReply(value)).toThrow();
});
