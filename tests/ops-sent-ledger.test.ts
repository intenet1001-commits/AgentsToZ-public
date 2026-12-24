import {afterEach,describe,expect,test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {createCipheriv,randomBytes} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsSentLedger,OPS_SENT_LEDGER_REUSED,OPS_SENT_PAGE_BUDGET_BYTES,opsSentLedgerQuery,type OpsSentLedgerPort} from '../src/opsSentLedger';
import {normalizeOpsSentPage,opsSentPhase,opsSentResendable,opsSentSettled,type OpsSentRequest} from '../src/opsSentLedgerModel';
import {createOpsRequestDispatch,opsRequestFailureOutcome} from '../src/opsRequestDispatch';
import {AgentDialogueHostError} from '../src/agentDialogueHost';
import {OPS_REQUEST_NOT_FOUND_MESSAGE,type OpsRequestReceipt} from '../src/opsRequestProtocol';
import {deriveFanoutRequestId} from '../src/opsRequestFanout';

// 2026-11-07 「아젠투지 대화」 창: the sending Mac keeps what it sent, so each device's room can show its requests and offer
// 「같은 요청 확인」 for any whose outcome is unknown. Before this only the last request ID lived in the browser.

const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const id=(n:number)=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const NOW=Date.parse('2026-11-07T12:00:00Z');
const key=(n=7)=>({read:async()=>Buffer.alloc(32,n),create:async()=>Buffer.alloc(32,n)});
function ledger(limits={}){
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-sent-'));roots.push(dir);
  return {dir,ledger:new OpsSentLedger(dir,key(),limits)};
}
const receipt=(requestId:string,state:OpsRequestReceipt['state']='queued',extra:Partial<OpsRequestReceipt>={}):OpsRequestReceipt=>({
  version:'ops-request-v1',requestId,state,createdAt:NOW,updatedAt:NOW,windowOpened:false,
  ...(state==='completed'?{result:'끝났습니다.',evidence:'git log'}:{}),...extra});
const sent=(n:number,device='mac3',text='화면 연결 실패 원인 확인해 줘')=>({requestId:id(n),endpointId:id(900),deviceId:device,displayName:'3호-회사',text});

describe('the encrypted ledger',()=>{
  test('terminal receipt reads preserve the original request, device, voice scope and retention',async()=>{
    const {ledger:store}=ledger({retentionMs:1_000});
    const task=sent(25),voiceScope='a'.repeat(64),final=receipt(task.requestId,'completed');
    await store.beginRequest({...task,voiceScope},NOW);
    await store.recordRequest(task.requestId,{receipt:final},NOW);
    expect(await store.requestTerminalReceipt(task.requestId,task.deviceId,NOW+10,voiceScope)).toEqual(final);
    expect(await store.requestTerminalReceipt(task.requestId,task.deviceId,NOW+10,'b'.repeat(64))).toBeNull();
    expect(await store.requestTerminalReceipt(task.requestId,'other-device',NOW+10,voiceScope)).toBeNull();
    expect(await store.requestTerminalReceipt(task.requestId,task.deviceId,NOW+1001,voiceScope)).toBeNull();
  });
  test('phone room receipts survive a host restart and only their original pairing can read or reuse them',async()=>{
    const {dir,ledger:store}=ledger();
    const scope='a'.repeat(64),intent='b'.repeat(64);
    await store.beginRequest({...sent(22),phoneRoom:{scope,intent}},NOW);
    await store.beginRequest({...sent(23),phoneRoom:{scope,intent,local:true}},NOW);
    await store.beginRequest(sent(24),NOW);
    await store.recordRequest(id(22),{receipt:receipt(id(22),'completed')},NOW);
    const restarted=new OpsSentLedger(dir,key());
    const ids=[id(22),id(23),id(24)];
    expect(await restarted.phoneRoomRequests(ids,'c'.repeat(64),NOW)).toEqual([]);
    const rows=await restarted.phoneRoomRequests(ids,scope,NOW);
    expect(rows.map(row=>[row.request.requestId,row.local,row.request.receipt?.state])).toEqual([[id(22),false,'completed'],[id(23),true,undefined]]);
    await expect(restarted.beginRequest({...sent(22),phoneRoom:{scope,intent:'d'.repeat(64)}},NOW)).rejects.toThrow(OPS_SENT_LEDGER_REUSED);
    const publicRows=(await restarted.list()).requests;
    expect(publicRows.every(row=>!Object.hasOwn(row,'phoneRoom'))).toBe(true);
    expect(publicRows.find(row=>row.requestId===id(23))?.followUp).toBeUndefined();
  });
  test('a pairing recovers its exact fan-out outside the recent page without claiming older unscoped entries',async()=>{
    const {dir,ledger:store}=ledger();
    const phoneScope='a'.repeat(64),otherScope='b'.repeat(64),fanoutId=id(42),question='원래 질문';
    await store.beginFanout({fanoutId,question,phoneScope},NOW);
    await store.recordFanout(fanoutId,{asked:true},NOW+1);
    for(let slot=1;slot<=3;slot++)await store.beginFanout({fanoutId:id(42+slot),question:`최근 질문 ${slot}`},NOW+slot);
    const restarted=new OpsSentLedger(dir,key());
    expect((await restarted.page({kind:'fanout',limit:3})).fanouts.map(row=>row.fanoutId)).not.toContain(fanoutId);
    expect(await restarted.phoneRoomFanout(fanoutId,phoneScope,NOW+4)).toMatchObject({fanoutId,question,asked:true});
    expect(await restarted.phoneRoomFanout(fanoutId,otherScope,NOW+4)).toBeNull();
    expect(await restarted.phoneRoomFanout(fanoutId,phoneScope,NOW+31*24*60*60_000)).toBeNull();
    await expect(restarted.beginFanout({fanoutId,question,phoneScope:otherScope},NOW+4)).rejects.toThrow(OPS_SENT_LEDGER_REUSED);
    await restarted.beginFanout({fanoutId:id(43),question:'최근 질문 1',phoneScope},NOW+5);
    expect(await restarted.phoneRoomFanout(id(43),phoneScope,NOW+6)).toBeNull();
    const displayed=(await restarted.list()).fanouts.find(row=>row.fanoutId===fanoutId);
    expect(displayed).toBeDefined();
    expect(displayed).not.toHaveProperty('phoneScope');
  });
  test('late polling cannot replace the original completed phone task or a fan-out answer',async()=>{
    const {dir,ledger:store}=ledger();
    const scope='a'.repeat(64),intent='b'.repeat(64),task=sent(22),fanout=id(23);
    const endpointId=task.endpointId,deviceId=task.deviceId,displayName=task.displayName;
    const fanoutRequestId=deriveFanoutRequestId(fanout,endpointId);
    const result=receipt(task.requestId,'completed',{updatedAt:NOW+2});
    const fanoutResult=receipt(fanoutRequestId,'completed',{updatedAt:NOW+2});
    await store.beginRequest({...task,phoneRoom:{scope,intent}},NOW);
    await store.beginFanout({fanoutId:fanout,question:'상태를 알려 주세요.'},NOW);
    await store.recordRequest(task.requestId,{receipt:result},NOW+3);
    await store.recordFanout(fanout,{asked:true,devices:[{endpointId,deviceId,displayName,requestId:fanoutRequestId,receipt:fanoutResult}]},NOW+3);

    const restarted=new OpsSentLedger(dir,key());
    await restarted.recordRequest(task.requestId,{receipt:receipt(task.requestId,'running',{updatedAt:NOW+1})},NOW+4);
    await restarted.recordFanout(fanout,{read:true,devices:[{endpointId,deviceId,displayName,requestId:fanoutRequestId,
      receipt:receipt(fanoutRequestId,'running',{updatedAt:NOW+2})}]},NOW+4);
    const phone=(await restarted.phoneRoomRequests([task.requestId],scope,NOW+4))[0]?.request.receipt;
    const answer=(await restarted.list({kind:'fanout'})).fanouts[0]?.devices[0]?.receipt;
    expect([phone,answer]).toEqual([result,fanoutResult]);
    await restarted.recordFanout(fanout,{asked:true,devices:[{endpointId,deviceId,displayName,requestId:fanoutRequestId,
      receipt:receipt(fanoutRequestId,'queued',{updatedAt:NOW+1})}]},NOW+5);
    expect((await restarted.list({kind:'fanout'})).fanouts[0]?.devices[0]?.receipt).toEqual(fanoutResult);
  });

  test('a verified result resolves a prior uncertain receipt even if the receiver clock moved back',async()=>{
    const {ledger:store}=ledger();
    const task=sent(25),running=receipt(task.requestId,'running',{updatedAt:NOW+3}),result=receipt(task.requestId,'completed',{updatedAt:NOW+2});
    await store.beginRequest(task,NOW);
    await store.recordRequest(task.requestId,{receipt:running},NOW+1);
    await store.recordRequest(task.requestId,{receipt:receipt(task.requestId,'queued',{updatedAt:NOW+1})},NOW+2);
    expect((await store.list()).requests[0]?.receipt).toEqual(running);
    await store.recordRequest(task.requestId,{receipt:receipt(task.requestId,'unknown',{updatedAt:NOW+3})},NOW+3);
    await store.recordRequest(task.requestId,{receipt:result},NOW+4);
    expect((await store.list()).requests[0]?.receipt).toEqual(result);
  });
  test.each([false,true])('two first submissions establish one verifier (separate instances: %p)',async(separate)=>{
    const {dir}=ledger();
    let release!:()=>void;
    const wait=new Promise<void>(resolve=>{release=resolve;});
    const gatedKeys={read:async()=>{await wait;return Buffer.alloc(32,7);},create:async()=>{throw Error('unexpected key creation');}};
    const first=new OpsSentLedger(dir,gatedKeys),second=separate?new OpsSentLedger(dir,gatedKeys):first;
    const own='a'.repeat(64),other='b'.repeat(64);
    const pending=[first.beginRequest({...sent(8),voiceScope:own},NOW),second.beginRequest({...sent(9),voiceScope:other},NOW)];
    release();await Promise.all(pending);
    const reopened=new OpsSentLedger(dir,key());
    expect(await reopened.latestVoiceRequestId(own,NOW)).toBe(id(8));
    expect(await reopened.latestVoiceRequestId(other,NOW)).toBe(id(9));
  });

  test('the first voice request can be restored when the conversation view reads during initialization',async()=>{
    const {dir}=ledger(),scope='a'.repeat(64),original=sent(8);
    let release!:()=>void;
    const wait=new Promise<void>(resolve=>{release=resolve;});
    const initial=new OpsSentLedger(dir,{read:async()=>{await wait;return Buffer.alloc(32,7);},
      create:async()=>{throw Error('unexpected key creation');}});
    const sending=initial.beginRequest({...original,voiceScope:scope},NOW);
    const reading=initial.list({deviceId:original.deviceId});
    release();await Promise.all([sending,reading]);
    const reopened=new OpsSentLedger(dir,key());
    expect(await reopened.latestVoiceRequestId(scope,NOW)).toBe(original.requestId);
  });

  test('a delayed first key read uses the winner of concurrent initialization',async()=>{
    const {dir}=ledger(),scope='a'.repeat(64);
    let reads=0,release!:()=>void;
    const wait=new Promise<void>(resolve=>{release=resolve;});
    const later=new OpsSentLedger(dir,{read:async()=>{if(++reads===1){await wait;return null;}return Buffer.alloc(32,7);},
      create:async()=>{throw Error('must use the winning key');}});
    const pending=later.beginRequest({...sent(1),voiceScope:scope},NOW);
    await new OpsSentLedger(dir,key()).beginRequest({...sent(2),voiceScope:scope},NOW);
    release();await pending;
    expect(reads).toBe(2);
    expect(await new OpsSentLedger(dir,key()).latestVoiceRequestId(scope,NOW)).toBe(id(1));
  });

  test('a wrong key, duplicate verifier or missing metadata never claims an old request',async()=>{
    const {dir,ledger:initial}=ledger(),scope='a'.repeat(64);
    await initial.beginRequest({...sent(8),voiceScope:scope},NOW);
    await expect(new OpsSentLedger(dir,{read:async()=>null,create:async()=>{throw Error('must not replace a missing key');}}).latestVoiceRequestId(scope,NOW)).rejects.toThrow('OPS_SENT_KEY_MISSING');
    await expect(new OpsSentLedger(dir,key(5)).latestVoiceRequestId(scope,NOW)).rejects.toThrow('OPS_SENT_KEY_INVALID');
    const file=readdirSync(dir,{recursive:true}).find(path=>String(path).endsWith('ops-sent.v1.sqlite'))!;
    const db=new Database(join(dir,String(file)));
    try{
      db.exec('INSERT INTO metadata SELECT * FROM metadata');
      await expect(initial.latestVoiceRequestId(scope,NOW)).rejects.toThrow('OPS_SENT_SCHEMA_UNSUPPORTED');
      db.exec('DELETE FROM metadata');
      await expect(initial.latestVoiceRequestId(scope,NOW)).rejects.toThrow('OPS_SENT_METADATA_MISSING');
    }finally{db.close();}
  });

  test('an older encrypted mobile row keeps its receipt scope without offering unscoped follow-up',async()=>{
    const {dir,ledger:initial}=ledger();
    const original=sent(1),scope='a'.repeat(64);
    await initial.beginRequest({...original,voiceScope:scope},NOW);
    const file=readdirSync(dir,{recursive:true}).find(path=>String(path).endsWith('ops-sent.v1.sqlite'))!;
    const overwriteLegacy=(admission?:unknown)=>{
      const rowId='r:'+original.requestId,nonce=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',Buffer.alloc(32,7),nonce);
      cipher.setAAD(Buffer.from(rowId));
      const body=Buffer.concat([cipher.update(JSON.stringify({
        ...original,kind:'request',createdAt:NOW,updatedAt:NOW,followUp:true,voice:{scope,endpointId:original.endpointId,admission},
      })),cipher.final()]);
      const db=new Database(join(dir,String(file)));
      try{db.query('UPDATE sent SET nonce=?, body=?, tag=? WHERE id=?').run(nonce,body,cipher.getAuthTag(),rowId);}
      finally{db.close();}
    };
    overwriteLegacy();
    const reopened=new OpsSentLedger(dir,key());
    expect(await reopened.latestVoiceRequestId(scope,NOW)).toBe(original.requestId);
    expect((await reopened.list()).requests[0]).toMatchObject({requestId:original.requestId});
    expect((await reopened.list()).requests[0]!.followUp).toBeUndefined();
    await initial.beginRequest({...sent(2),voiceScope:scope},NOW);
    await expect(reopened.latestVoiceRequestId(scope,NOW)).rejects.toThrow('같은 시각');
    for(const invalid of [null,0,-1,1.5,'2',Number.MAX_SAFE_INTEGER+1]){
      overwriteLegacy(invalid);
      await expect(reopened.latestVoiceRequestId(scope,NOW)).rejects.toThrow('같은 시각');
    }
    await initial.beginRequest({...sent(3),voiceScope:scope},NOW);
    overwriteLegacy(1);
    // The highest ordinal is read first. Repeated lower ordinals still make this group inconsistent.
    await expect(reopened.latestVoiceRequestId(scope,NOW)).rejects.toThrow('같은 시각');
    expect(await reopened.voiceRequestRoute(original.requestId,scope,NOW)).toEqual({endpointId:original.endpointId,deviceId:original.deviceId});
  });

  test('finds the latest original voice request of the exact scope after a restart',async()=>{
    const {dir,ledger:initial}=ledger();
    const own='a'.repeat(64),other='b'.repeat(64);
    expect(await initial.latestVoiceRequestId(own,NOW)).toBeNull();
    expect(readdirSync(dir,{recursive:true}).some(path=>String(path).endsWith('ops-sent.v1.sqlite'))).toBe(false);
    await initial.beginRequest({...sent(1),voiceScope:own},NOW);
    await initial.beginRequest({...sent(2),voiceScope:own},NOW+1);
    await initial.beginRequest({...sent(3),voiceScope:other},NOW+2);
    await initial.beginRequest(sent(4),NOW+3);
    await initial.recordRequest(id(1),{receipt:receipt(id(1),'completed')},NOW+4);
    const reopened=new OpsSentLedger(dir,key());
    expect(await reopened.latestVoiceRequestId(own,NOW+5)).toBe(id(2));
    expect(await reopened.latestVoiceRequestId(other,NOW+5)).toBe(id(3));
    expect(await reopened.latestVoiceRequestId('c'.repeat(64),NOW+5)).toBeNull();
    expect(await reopened.latestVoiceRequestId(own,NOW+31*24*60*60_000)).toBeNull();
  });

  test('same-millisecond cold recovery uses original admission order after an earlier receipt changes',async()=>{
    const {dir,ledger:initial}=ledger(),own='a'.repeat(64),other='b'.repeat(64);
    await initial.beginRequest({...sent(90),voiceScope:own},NOW);
    await initial.beginRequest({...sent(10),voiceScope:own},NOW);
    await initial.beginRequest({...sent(99),voiceScope:other},NOW);
    await initial.recordRequest(id(90),{receipt:receipt(id(90),'completed')},NOW+1);
    const reopened=new OpsSentLedger(dir,key());
    expect(await reopened.latestVoiceRequestId(own,NOW+2)).toBe(id(10));
    expect(await reopened.latestVoiceRequestId(other,NOW+2)).toBe(id(99));
  });

  test('voice ownership survives a restart without exposing a scope or claiming an earlier request',async()=>{
    const {dir,ledger:initial}=ledger();
    const voiceScope='a'.repeat(64),otherScope='b'.repeat(64),voice=sent(1),desktop=sent(2);
    await initial.beginRequest({...voice,voiceScope},NOW);
    await initial.beginRequest(desktop,NOW);
    const reopened=new OpsSentLedger(dir,key());
    expect(await reopened.voiceRequestRoute(voice.requestId,voiceScope,NOW)).toEqual({endpointId:voice.endpointId,deviceId:voice.deviceId});
    expect(await reopened.voiceRequestRoute(voice.requestId,otherScope,NOW)).toBeNull();
    expect(await reopened.voiceRequestRoute(voice.requestId,voiceScope,NOW+31*24*60*60_000)).toBeNull();
    await expect(reopened.beginRequest({...voice,voiceScope:otherScope},NOW)).rejects.toThrow(OPS_SENT_LEDGER_REUSED);
    await expect(reopened.beginRequest({...desktop,voiceScope},NOW)).rejects.toThrow(OPS_SENT_LEDGER_REUSED);
    await reopened.beginRequest({...voice,endpointId:id(901)},NOW+1000);
    expect(await reopened.voiceRequestRoute(voice.requestId,voiceScope,NOW+1000)).toEqual({endpointId:voice.endpointId,deviceId:voice.deviceId});
    const page=await reopened.page();
    expect(page.requests).toHaveLength(2);
    expect(page.requests.every(row=>!('voice' in row))).toBe(true);
  });

  test('a Windows sender without the native route refuses before sending and preserves earlier unknown requests',async()=>{
    const {ledger:sentLedger}=ledger();
    const target=sent(1),fanoutId=id(99),fanoutRequestId=deriveFanoutRequestId(fanoutId,target.endpointId);
    const device={endpointId:target.endpointId,deviceId:target.deviceId,displayName:target.displayName,kind:'ops' as const,platform:'darwin' as const};
    let missingRoute=false,calls=0;
    const options={
      host:{complete:async()=>{throw Error('not used');}},
      devices:async()=>({inside:true,devices:[device]}),
      call:async()=>{
        calls++;
        throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','No receipt',504,'unknown');
      },
      ledger:sentLedger,now:()=>NOW,
    };
    const dispatch=(value:object)=>createOpsRequestDispatch({...options,windowsNativeTransportMissing:missingRoute})(value);
    const submit={operation:'submit',endpointId:target.endpointId,requestId:target.requestId,text:target.text};
    const ask={operation:'ask',fanoutId,endpointIds:[target.endpointId],question:target.text};
    await expect(dispatch(submit)).rejects.toMatchObject({code:'AGENT_DIALOGUE_CONTROL_TIMEOUT'});
    await dispatch(ask);
    expect(calls).toBe(2);
    missingRoute=true;
    for(const request of [submit,{operation:'status',endpointId:target.endpointId,requestId:target.requestId}]){
      const error=await dispatch(request).then(()=>null,e=>e);
      expect(error).toMatchObject({code:'OPS_REQUEST_SENDER_NOT_ENROLLED'});
      expect(opsRequestFailureOutcome(error)).toBe('not-sent');
    }
    const repeated=await dispatch(ask);
    expect(repeated.devices).toEqual([expect.objectContaining({requestId:fanoutRequestId,error:expect.objectContaining({
      code:'OPS_REQUEST_SENDER_NOT_ENROLLED',outcome:'not-sent',
    })})]);
    const listed=await sentLedger.list();
    expect(listed.requests[0]?.failure?.outcome).toBe('unknown');
    expect(listed.fanouts[0]?.devices[0]?.error?.outcome).toBe('unknown');
    expect(calls).toBe(2);
  });
  test('a request is listed newest first per device, and its text is ciphertext on disk',async()=>{
    const {dir,ledger:l}=ledger();
    await l.beginRequest(sent(1),NOW);
    await l.beginRequest(sent(2,'mac1','다른 기기 작업'),NOW+1);
    await l.beginRequest(sent(3),NOW+2);
    await l.recordRequest(id(1),{receipt:receipt(id(1),'completed')},NOW+3);
    const room=await l.list({deviceId:'mac3'});
    expect(room.requests.map(r=>r.requestId)).toEqual([id(3),id(1)]);
    expect(room.fanouts).toEqual([]);
    expect(room.requests[1]!.receipt?.state).toBe('completed');
    expect((await l.list()).requests.map(r=>r.requestId)).toEqual([id(3),id(2),id(1)]);
    const files=readdirSync(dir,{recursive:true}).map(String).filter(f=>f.includes('ops-sent'));
    expect(files.some(f=>f.endsWith('ops-sent.v1.sqlite'))).toBe(true);
    for(const f of files)expect(readFileSync(join(dir,f)).includes(Buffer.from('화면 연결'))).toBe(false);
  });
  test('the same ID is a retry only with the same device and text; a retry drops the last attempt’s failure and not-found',async()=>{
    const {ledger:l}=ledger();
    await l.beginRequest(sent(1),NOW);
    await l.recordRequest(id(1),{failure:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',outcome:'unknown',message:'제때 답하지 않았습니다.',at:NOW}},NOW);
    await l.recordRequest(id(1),{check:{code:'OPS_REQUEST_NOT_FOUND',outcome:'answered',message:OPS_REQUEST_NOT_FOUND_MESSAGE,at:NOW}},NOW);
    expect(opsSentPhase((await l.list()).requests[0]!)).toBe('not-found');
    const reused=await l.beginRequest(sent(1,'mac3','다른 작업'),NOW).then(()=>null,e=>e);
    expect([reused?.code,reused?.message]).toEqual(['OPS_REQUEST_INVALID',OPS_SENT_LEDGER_REUSED]);
    expect(await l.beginRequest(sent(1,'mac1'),NOW).then(()=>null,e=>e.code)).toBe('OPS_REQUEST_INVALID');
    await l.beginRequest(sent(1),NOW+5);
    const row=(await l.list()).requests[0]!;
    expect([row.failure,row.check,opsSentPhase(row),row.createdAt,row.updatedAt]).toEqual([undefined,undefined,'sending',NOW,NOW+5]);
  });
  test('recording an ID that was never sent from here writes nothing',async()=>{
    const {ledger:l}=ledger();
    await l.beginRequest(sent(1),NOW);
    await l.recordRequest(id(2),{receipt:receipt(id(2))},NOW);
    await l.recordFanout(id(3),{devices:[]},NOW);
    expect((await l.list()).requests.map(r=>r.requestId)).toEqual([id(1)]);
    expect((await l.list()).fanouts).toEqual([]);
  });
  test('a receipt ends a failed read’s doubt; a failed read never erases the receipt',async()=>{
    const {ledger:l}=ledger();
    await l.beginRequest(sent(1),NOW);
    await l.recordRequest(id(1),{receipt:receipt(id(1),'running')},NOW);
    await l.recordRequest(id(1),{check:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',outcome:'unknown',message:'늦음',at:NOW}},NOW);
    let row=(await l.list()).requests[0]!;
    expect([opsSentPhase(row),row.receipt?.state,row.check?.code]).toEqual(['pending','running','AGENT_DIALOGUE_CONTROL_TIMEOUT']);
    await l.recordRequest(id(1),{receipt:receipt(id(1),'completed')},NOW);
    row=(await l.list()).requests[0]!;
    expect([opsSentPhase(row),row.check]).toEqual(['done',undefined]);
  });
  test('past 30 days rows go; a full ledger drops settled rows first and refuses only when every row is still open',async()=>{
    const {ledger:l}=ledger({maxRequests:3});
    await l.beginRequest(sent(1),NOW-31*24*60*60_000);
    await l.beginRequest(sent(2),NOW);
    expect((await l.list()).requests.map(r=>r.requestId)).toEqual([id(2)]);
    await l.recordRequest(id(2),{receipt:receipt(id(2),'completed')},NOW);
    await l.beginRequest(sent(3),NOW+1);await l.beginRequest(sent(4),NOW+2);
    // Full: the settled row (2) gives way to the new one.
    await l.beginRequest(sent(5),NOW+3);
    expect((await l.list()).requests.map(r=>r.requestId)).toEqual([id(5),id(4),id(3)]);
    const full=await l.beginRequest(sent(6),NOW+4).then(()=>null,e=>e);
    expect(full?.code).toBe('OPS_REQUEST_LEDGER_FULL');
    expect(opsRequestFailureOutcome(full)).toBe('not-sent');
    // A retry of a row already in the ledger is not a new row and is never refused for space.
    await l.beginRequest(sent(5),NOW+5);
  });
  test('another key cannot read it',async()=>{
    const {dir,ledger:l}=ledger();
    await l.beginRequest(sent(1),NOW);
    const other=new OpsSentLedger(dir,key(9));
    expect(await other.list().then(()=>null,e=>String(e))).toContain('OPS_SENT_KEY_INVALID');
  });
  test('a fan-out keeps each device’s own answer; a later read merges by device and never drops a receipt',async()=>{
    const {ledger:l}=ledger();
    await l.beginFanout({fanoutId:id(50),question:'최근 고친 것을 알려줘'},NOW);
    let row=(await l.list()).fanouts[0]!;
    expect([row.asked,opsSentSettled(row)]).toEqual([undefined,false]);
    const one={endpointId:id(901),deviceId:'mac1',displayName:'1호',requestId:deriveFanoutRequestId(id(50),id(901))};
    const three={endpointId:id(903),deviceId:'mac3',displayName:'3호',requestId:deriveFanoutRequestId(id(50),id(903))};
    await l.recordFanout(id(50),{devices:[{...one,receipt:receipt(one.requestId,'running')},{...three,error:{code:'X',error:'모름',outcome:'unknown'}}],
      skipped:[{endpointId:id(902),deviceId:'pc2',displayName:'2호',reason:'not-mac',message:'Windows PC라 …'}],asked:true},NOW);
    await l.recordFanout(id(50),{devices:[{...one,error:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',error:'늦음',outcome:'unknown'}},
      {...three,receipt:receipt(three.requestId,'completed')}]},NOW+1);
    row=(await l.list()).fanouts[0]!;
    expect(row.devices.map(d=>[d.displayName,d.receipt?.state])).toEqual([['1호','running'],['3호','completed']]);
    expect(row.skipped.map(s=>s.reason)).toEqual(['not-mac']);
    expect(opsSentSettled(row)).toBe(false);
    await l.recordFanout(id(50),{devices:[{...one,receipt:receipt(one.requestId,'completed')}]},NOW+2);
    expect(opsSentSettled((await l.list()).fanouts[0]!)).toBe(true);
    expect((await l.list({deviceId:'mac1'})).fanouts).toEqual([]);
    expect(await l.beginFanout({fanoutId:id(50),question:'다른 질문'},NOW).then(()=>null,e=>e.message)).toBe(OPS_SENT_LEDGER_REUSED);
  });
});

describe('a fan-out read never decides how the submit went (2026-11-08)',()=>{
  const one={endpointId:id(901),deviceId:'mac1',displayName:'1호',requestId:deriveFanoutRequestId(id(60),id(901))};
  const three={endpointId:id(903),deviceId:'mac3',displayName:'3호',requestId:deriveFanoutRequestId(id(60),id(903))};
  test('a failed read keeps an unknown submit unknown and unsettled; only a receipt ends it',async()=>{
    const {ledger:l}=ledger();
    await l.beginFanout({fanoutId:id(60),question:'최근 고친 것을 알려줘'},NOW);
    await l.recordFanout(id(60),{devices:[{...one,error:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',error:'늦음',outcome:'unknown'}},{...three,receipt:receipt(three.requestId,'completed')}],
      skipped:[],asked:true},NOW);
    // 1호 briefly dropped off the relay: the read never left this Mac. That says nothing about the question it may hold.
    await l.recordFanout(id(60),{devices:[{...one,error:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',error:'닿지 않음',outcome:'not-sent'}}],read:true},NOW+5_000);
    let row=(await l.list()).fanouts[0]!;
    let device=row.devices.find(d=>d.endpointId===one.endpointId)!;
    expect([device.error?.outcome,device.error?.code,device.check?.code,device.check?.at]).toEqual(['unknown','AGENT_DIALOGUE_CONTROL_TIMEOUT','AGENT_DIALOGUE_CONTROL_UNREACHED',NOW+5_000]);
    expect(opsSentSettled(row)).toBe(false);
    // A device that left the list for a moment is the same: a read that could not be made.
    await l.recordFanout(id(60),{devices:[{...one,error:{code:'OPS_REQUEST_TARGET',error:'없음',outcome:'not-sent'}}],read:true},NOW+6_000);
    expect((await l.list()).fanouts[0]!.devices.find(d=>d.endpointId===one.endpointId)!.error?.outcome).toBe('unknown');
    // The late answer still lands.
    await l.recordFanout(id(60),{devices:[{...one,receipt:receipt(one.requestId,'completed')}],read:true},NOW+60_000);
    row=(await l.list()).fanouts[0]!;device=row.devices.find(d=>d.endpointId===one.endpointId)!;
    expect([device.receipt?.state,device.check,device.error,opsSentSettled(row)]).toEqual(['completed',undefined,undefined,true]);
    // A read for an endpoint this fan-out never asked adds nothing.
    await l.recordFanout(id(60),{devices:[{endpointId:id(905),deviceId:'mac5',displayName:'5호',requestId:id(61),error:{code:'X',error:'e',outcome:'not-sent'}}],read:true},NOW+61_000);
    expect((await l.list()).fanouts[0]!.devices.map(d=>d.endpointId)).toEqual([one.endpointId,three.endpointId]);
  });
  test('asking one device again under the same fanoutId keeps the other devices’ skipped reasons',async()=>{
    const {ledger:l}=ledger();
    await l.beginFanout({fanoutId:id(60),question:'q'},NOW);
    await l.recordFanout(id(60),{devices:[{...three,receipt:receipt(three.requestId,'running')}],asked:true,
      skipped:[{endpointId:id(901),deviceId:'mac1',displayName:'1호',reason:'stale',message:'최근 30분 …'},{endpointId:id(902),deviceId:'pc2',displayName:'2호',reason:'not-mac',message:'Windows PC라 …'}]},NOW);
    // The person asks the quiet 1호 too: same fanoutId, only that endpoint.
    await l.beginFanout({fanoutId:id(60),question:'q'},NOW+1);
    await l.recordFanout(id(60),{devices:[{...one,receipt:receipt(one.requestId,'queued')}],skipped:[],asked:true},NOW+2);
    const row=(await l.list()).fanouts[0]!;
    expect(row.devices.map(d=>[d.displayName,d.receipt?.state])).toEqual([['3호','running'],['1호','queued']]);
    expect(row.skipped.map(s=>s.displayName)).toEqual(['2호']);
  });
});

describe('a read that brings nothing new writes nothing (2026-11-08)',()=>{
  const nonce=async(l:OpsSentLedger,q:{deviceId?:string;kind?:'request'|'fanout'})=>{const p=await l.page(q);return p.rev;};
  test('the same receipt or the same failed read again leaves the row, its updatedAt and the page rev as they were',async()=>{
    const {ledger:l}=ledger();
    await l.beginRequest(sent(1),NOW);
    await l.recordRequest(id(1),{receipt:receipt(id(1),'running')},NOW+1);
    const q={deviceId:'mac3',kind:'request' as const},rev=await nonce(l,q);
    // The window reads a running task every few seconds: the same receipt comes back each time.
    await l.recordRequest(id(1),{receipt:receipt(id(1),'running')},NOW+5_000);
    expect((await l.list()).requests[0]!.updatedAt).toBe(NOW+1);
    expect(await l.page({...q,rev})).toEqual({unchanged:true,rev});
    // A read that could not reach the other Mac, repeated within the window's 30 s wait, is the same news.
    await l.recordRequest(id(1),{check:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',outcome:'not-sent',message:'닿지 않음',at:NOW+6_000}},NOW+6_000);
    const unreached=await nonce(l,q);expect(unreached).not.toBe(rev);
    await l.recordRequest(id(1),{check:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',outcome:'not-sent',message:'닿지 않음',at:NOW+12_000}},NOW+12_000);
    expect(await l.page({...q,rev:unreached})).toEqual({unchanged:true,rev:unreached});
    // Once that wait is over its time is refreshed, so the wait starts again from the latest unreachable read.
    await l.recordRequest(id(1),{check:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',outcome:'not-sent',message:'닿지 않음',at:NOW+36_000}},NOW+36_000);
    expect((await l.list()).requests[0]!.check?.at).toBe(NOW+36_000);
    // A 「없음」 read always keeps its own time: the finisher counts from it.
    await l.recordRequest(id(1),{check:{code:'OPS_REQUEST_NOT_FOUND',outcome:'answered',message:OPS_REQUEST_NOT_FOUND_MESSAGE,at:NOW+40_000}},NOW+40_000);
    await l.recordRequest(id(1),{check:{code:'OPS_REQUEST_NOT_FOUND',outcome:'answered',message:OPS_REQUEST_NOT_FOUND_MESSAGE,at:NOW+45_000}},NOW+45_000);
    expect((await l.list()).requests[0]!.check?.at).toBe(NOW+45_000);
    // A changed receipt is a new page.
    const before=await nonce(l,q);
    await l.recordRequest(id(1),{receipt:receipt(id(1),'completed')},NOW+50_000);
    const page=await l.page({...q,rev:before});
    expect('unchanged' in page).toBe(false);
    expect('requests' in page&&page.requests[0]!.receipt?.state).toBe('completed');
  });
  test('a fan-out read that repeats a receipt or a failure is not written; the rev names one query only',async()=>{
    const {ledger:l}=ledger();
    const one={endpointId:id(901),deviceId:'mac1',displayName:'1호',requestId:deriveFanoutRequestId(id(60),id(901))};
    await l.beginFanout({fanoutId:id(60),question:'q'},NOW);
    await l.recordFanout(id(60),{devices:[{...one,receipt:receipt(one.requestId,'running')}],skipped:[],asked:true},NOW);
    const rev=await nonce(l,{kind:'fanout'});
    await l.recordFanout(id(60),{devices:[{...one,receipt:receipt(one.requestId,'running')}],read:true},NOW+5_000);
    await l.recordFanout(id(60),{devices:[{...one,error:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',error:'늦음',outcome:'unknown'}}],read:true},NOW+10_000);
    const failed=await nonce(l,{kind:'fanout'});expect(failed).not.toBe(rev);
    await l.recordFanout(id(60),{devices:[{...one,error:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',error:'늦음',outcome:'unknown'}}],read:true},NOW+15_000);
    expect(await l.page({kind:'fanout',rev:failed})).toEqual({unchanged:true,rev:failed});
    expect((await l.list()).fanouts[0]!.updatedAt).toBe(NOW+10_000);
    // The same rows under another shape (summaries, another size) are another page.
    expect('fanouts' in await l.page({kind:'fanout',summary:true,rev:failed})).toBe(true);
    expect('fanouts' in await l.page({kind:'fanout',limit:5,rev:failed})).toBe(true);
  });
  test('a fan-out device read 「없음」 again is not written again: nothing reads that time for a fan-out',async()=>{
    // The window keeps reading such a device (its submit may still be admitted), every 5 s at first. Each repeat used to
    // rewrite the row with the new time, so every read re-encrypted it and sent 전체방 its whole page again.
    const {ledger:l}=ledger();
    const one={endpointId:id(901),deviceId:'mac1',displayName:'1호',requestId:deriveFanoutRequestId(id(60),id(901))};
    const notFound={code:'OPS_REQUEST_NOT_FOUND',error:OPS_REQUEST_NOT_FOUND_MESSAGE,outcome:'answered' as const};
    await l.beginFanout({fanoutId:id(60),question:'q'},NOW);
    await l.recordFanout(id(60),{devices:[{...one,error:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',error:'늦음',outcome:'unknown'}}],skipped:[],asked:true},NOW);
    await l.recordFanout(id(60),{devices:[{...one,error:notFound}],read:true},NOW+5_000);
    const rev=(await l.page({kind:'fanout'})).rev;
    await l.recordFanout(id(60),{devices:[{...one,error:notFound}],read:true},NOW+10_000);
    expect(await l.page({kind:'fanout',rev})).toEqual({unchanged:true,rev});
    const row=(await l.list()).fanouts[0]!,device=row.devices[0]!;
    expect([row.updatedAt,device.check?.code,device.check?.at,device.error?.outcome,opsSentSettled(row)])
      .toEqual([NOW+5_000,'OPS_REQUEST_NOT_FOUND',NOW+5_000,'unknown',false]);
    // A sent request's 「없음」 still keeps each read's time: the finisher counts from it (above).
  });
});

describe('the dispatch writes before it sends',()=>{
  const devices=[{endpointId:id(901),deviceId:'mac1',displayName:'1호',kind:'ops' as const,lastSeenAt:new Date(NOW).toISOString(),platform:'darwin' as const},
    {endpointId:id(902),deviceId:'pc2',displayName:'2호',kind:'ops' as const,lastSeenAt:new Date(NOW).toISOString(),platform:'win32' as const},
    {endpointId:id(903),deviceId:'mac3',displayName:'3호',kind:'ops' as const,lastSeenAt:new Date(NOW).toISOString(),platform:'darwin' as const}];
  function make(port:OpsSentLedgerPort,answer:(endpointId:string,request:Record<string,unknown>,expectedDeviceId?:string)=>Promise<Record<string,unknown>>,roster=()=>devices){
    const calls:Record<string,unknown>[]=[];
    const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},devices:async()=>({inside:true,devices:roster()}),now:()=>NOW,sleep:async()=>{},
      ledger:port,call:async(endpointId,request,_timeout,expectedDeviceId?:string)=>{calls.push(request);return answer(endpointId,request,expectedDeviceId);}});
    return {calls,dispatch};
  }
  test('a scheduled report retry rechecks its original ledger, and a restart reads the in-flight ID',async()=>{
    const {dir,ledger:l}=ledger(),[first,skipped,accepted]=devices;
    const fanoutId=id(60),question='정기 업무보고를 확인해 주세요.';
    const requestId=deriveFanoutRequestId(fanoutId,first!.endpointId);
    const different={fanoutId:id(61),question,endpointIds:[first!.endpointId]};
    const retry={fanoutId,question,endpointIds:devices.map(device=>device.endpointId)};
    let initial=true;
    const writeAhead:string[]=[];
    const answer=async(endpointId:string,request:Record<string,unknown>)=>{
      if(endpointId===first!.endpointId&&request.operation==='submit'){
        if(!initial){
          const row=await l.scheduledHallFanout(fanoutId,NOW);
          writeAhead.push(row!.devices.find(d=>d.endpointId===endpointId)!.error!.outcome);
        }
        throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_UNREACHED','offline',409,'not-sent');
      }
      return {ok:true,body:{receipt:receipt(String(request.requestId),request.operation==='status'?'completed':'running')}};
    };
    const {dispatch,calls}=make(l,answer);
    await expect(dispatch.retryScheduledHall(different,()=>true)).rejects.toMatchObject({code:'OPS_REQUEST_TARGET'});
    await l.beginFanout({...different,phoneScope:'phone-private'},NOW);
    expect(await l.scheduledHallFanout(different.fanoutId,NOW)).toBeNull();
    await expect(dispatch.retryScheduledHall(different,()=>true)).rejects.toMatchObject({code:'OPS_REQUEST_TARGET'});
    expect(calls).toEqual([]);
    await dispatch({operation:'ask',fanoutId,question});
    initial=false;
    await dispatch.retryScheduledHall(retry,()=>true);
    expect(writeAhead).toEqual(['unknown']);
    expect(calls.map(call=>[call.operation,call.requestId])).toEqual([
      ['submit',requestId],['submit',deriveFanoutRequestId(fanoutId,accepted!.endpointId)],['submit',requestId],
    ]);
    const prior=await l.scheduledHallFanout(fanoutId,NOW);
    expect(prior?.skipped.map(row=>row.endpointId)).toEqual([skipped!.endpointId]);
    expect(prior?.devices.find(row=>row.requestId===requestId)?.error?.outcome).toBe('not-sent');
    expect(prior?.devices.find(row=>row.endpointId===accepted!.endpointId)?.receipt?.state).toBe('running');

    // Power loss after saving the retry but before getting its response leaves the same request read-only.
    await l.beginFanout({...retry,scheduledRetry:true},NOW);
    const restarted=make(new OpsSentLedger(dir,key()),answer);
    await restarted.dispatch.retryScheduledHall(retry,()=>true);
    expect(restarted.calls).toEqual([]);
    await restarted.dispatch({operation:'ask-wait',fanoutId,endpointIds:[first!.endpointId],timeoutMs:0});
    expect(restarted.calls.map(call=>[call.operation,call.requestId])).toEqual([['status',requestId]]);
    expect((await l.scheduledHallFanout(fanoutId,NOW))?.devices.find(row=>row.requestId===requestId)?.receipt?.state).toBe('completed');
  });
  test('a submit is recorded before the call, and its receipt after',async()=>{
    const {ledger:l}=ledger();let seen:OpsSentRequest|undefined;
    const {dispatch}=make(l,async(_e,request)=>{seen=(await l.list()).requests[0];return {ok:true,body:{receipt:receipt(String(request.requestId))}};});
    const answer=await dispatch({operation:'submit',endpointId:id(903),requestId:id(1),text:'빌드해 줘'});
    expect((answer.receipt as OpsRequestReceipt).state).toBe('queued');
    expect([seen?.requestId,seen?.deviceId,seen?.text,seen&&opsSentPhase(seen)]).toEqual([id(1),'mac3','빌드해 줘','sending']);
    const row=(await l.list({deviceId:'mac3'})).requests[0]!;
    expect([row.displayName,opsSentPhase(row),row.receipt?.state]).toEqual(['3호','pending','queued']);
  });
  test('a single request reads only its original device, including after a new endpoint is issued',async()=>{
    const {dir,ledger:l}=ledger();
    const original=devices[2]!;
    let roster=[...devices];
    const wire:{endpointId:string;operation:unknown;requestId:unknown;deviceId?:string}[]=[];
    const answer=async(endpointId:string,request:Record<string,unknown>,deviceId?:string)=>{
      wire.push({endpointId,operation:request.operation,requestId:request.requestId,deviceId});
      return {ok:true,body:request.operation==='threads'?{requestId:request.requestId,threads:[]}:
        {receipt:receipt(String(request.requestId),request.operation==='submit'?'running':'completed')}};
    };
    const requestId=id(89),endpointId=original.endpointId;
    await make(l,answer,()=>roster).dispatch({operation:'submit',endpointId,requestId,text:'원래 기기에서 처리'});
    const restarted=make(new OpsSentLedger(dir,key()),answer,()=>roster).dispatch;
    roster=[{...original,deviceId:'replacement'},devices[0]!];
    const read=(operation:'status'|'wait'|'threads',target=endpointId)=>
      restarted({operation,endpointId:target,requestId,...(operation==='wait'?{timeoutMs:0}:{})});
    for(const operation of ['status','wait','threads'] as const)
      await expect(read(operation)).rejects.toMatchObject({code:'OPS_REQUEST_TARGET'});
    await expect(read('status',devices[0]!.endpointId)).rejects.toMatchObject({code:'OPS_REQUEST_TARGET'});
    expect((await l.list()).requests[0]?.receipt?.state).toBe('running');
    expect(wire).toEqual([{endpointId,operation:'submit',requestId,deviceId:original.deviceId}]);

    const rotated={...original,endpointId:id(905)};
    roster.push(rotated);
    await read('status');
    await read('wait');
    await read('threads',rotated.endpointId);
    expect(wire.slice(1)).toEqual(['status','status','threads'].map(operation=>
      ({endpointId:rotated.endpointId,operation,requestId,deviceId:original.deviceId})));
    expect((await l.list()).requests[0]?.receipt?.state).toBe('completed');
  });
  test.each(['completed','failed'] as const)('an unreachable receiver can return its original locally saved %s receipt',async state=>{
    const {dir,ledger:l}=ledger(),original=devices[2]!;
    const requestId=id(84),pendingId=id(85),endpointId=original.endpointId,voiceScope='a'.repeat(64);
    const final=receipt(requestId,state,{evidence:'원래 작업의 증거',...(state==='failed'?{message:'상대 기기에 기록된 실패 사유'}:{})});
    const initial=make(l,async(_endpoint,request)=>({ok:true,body:{receipt:request.requestId===requestId?final:receipt(pendingId,'running')}}));
    for(const id of [requestId,pendingId])await initial.dispatch({operation:'submit',endpointId,requestId:id,text:'원래 작업'},()=>true,voiceScope);

    const originalUnreachable=new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_UNREACHED','인증 연결에 닿지 않았습니다.',409,'not-sent');
    const transportTimeout=new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','조회 시간이 초과됐습니다.',504,'unknown');
    let calls=0;
    const restarted=make(new OpsSentLedger(dir,key()),async()=>{throw ++calls===2?transportTimeout:originalUnreachable;});
    const status={operation:'status',endpointId,requestId};
    expect(await restarted.dispatch(status)).toMatchObject({version:'ops-request-v1',receipt:final});
    expect(await restarted.dispatch({...status,operation:'wait',timeoutMs:0})).toMatchObject({receipt:final});
    const voiceStatus={operation:'status',requestId};
    expect(await restarted.dispatch(voiceStatus,()=>true,voiceScope)).toMatchObject({receipt:final});
    await expect(restarted.dispatch(voiceStatus,()=>true,'b'.repeat(64))).rejects.toMatchObject({code:'OPS_REQUEST_NOT_FOUND'});
    await expect(restarted.dispatch({...status,endpointId:devices[0]!.endpointId})).rejects.toMatchObject({code:'OPS_REQUEST_TARGET'});
    await expect(restarted.dispatch({...status,requestId:pendingId})).rejects.toBe(originalUnreachable);
    expect(restarted.calls).toEqual([requestId,requestId,requestId,pendingId].map(id=>({kind:'ops-request',operation:'status',requestId:id})));
    let active=true;
    const ended=make(l,async()=>{active=false;throw originalUnreachable;});
    await expect(ended.dispatch(status,()=>active)).rejects.toMatchObject({code:'OPS_REQUEST_CALLER_ENDED'});
  });
  test('a room submit refuses a changed device before writing or sending and can retry on the same device',async()=>{
    const {ledger:l}=ledger();
    const original=devices[2]!;
    let roster=[{...original,deviceId:'replacement'}];
    const {dispatch,calls}=make(l,async(_endpoint,request)=>({ok:true,body:{receipt:receipt(String(request.requestId))}}),()=>roster);
    const requestId=id(90),scope='a'.repeat(64),owner={scope,intent:'b'.repeat(64)};
    const request={operation:'submit',endpointId:original.endpointId,requestId,text:'지정한 기기에서 처리'};
    await expect(dispatch.submitToDevice(request,original.deviceId,()=>true,owner)).rejects.toMatchObject({code:'OPS_REQUEST_TARGET'});
    expect((await l.list()).requests).toEqual([]);
    expect(calls).toEqual([]);

    const endpointId=id(906);
    roster=[...roster,{...original,endpointId}];
    await dispatch.submitToDevice({...request,endpointId},original.deviceId,()=>true,owner);
    expect(calls).toEqual([{kind:'ops-request',operation:'submit',requestId,text:request.text}]);
    expect((await l.phoneRoomRequests([requestId],scope,NOW))[0]?.request).toMatchObject({deviceId:original.deviceId,endpointId});
  });
  test('a legacy read in flight cannot attach its answer to a newly admitted request to a different device',async()=>{
    const {ledger:l}=ledger();
    const {resolve:started,promise:readStarted}=Promise.withResolvers<void>();
    const {resolve:finish,promise:finishRead}=Promise.withResolvers<void>();
    const {dispatch}=make(l,async(_endpoint,request)=>{
      if(request.operation==='status'){started();await finishRead;}
      return {ok:true,body:{receipt:receipt(String(request.requestId),request.operation==='status'?'completed':'running')}};
    });
    const requestId=id(91);
    const read=dispatch({operation:'status',endpointId:devices[0]!.endpointId,requestId});
    await readStarted;
    try{await dispatch({operation:'submit',endpointId:devices[2]!.endpointId,requestId,text:'3호 작업'});}
    finally{finish();}
    await read;
    expect((await l.list()).requests[0]).toMatchObject({deviceId:devices[2]!.deviceId,receipt:{state:'running'}});
  });
  test('if the record cannot be written, nothing is sent and the caller may resend the same request',async()=>{
    const broken:OpsSentLedgerPort={beginRequest:async()=>{throw Error('disk full');},recordRequest:async()=>{},beginFanout:async()=>{throw Error('disk full');},recordFanout:async()=>{}};
    const {calls,dispatch}=make(broken,async()=>({ok:true}));
    const error=await dispatch({operation:'submit',endpointId:id(903),requestId:id(1),text:'빌드해 줘'}).then(()=>null,e=>e);
    expect([error?.code,opsRequestFailureOutcome(error)]).toEqual(['OPS_REQUEST_LEDGER','not-sent']);
    expect(error?.message).toContain('보내지 않았습니다');
    const ask=await dispatch({operation:'ask',fanoutId:id(50),question:'최근 고친 것을 알려줘'}).then(()=>null,e=>e);
    expect(ask?.code).toBe('OPS_REQUEST_LEDGER');
    expect(calls).toEqual([]);
  });
  test('a failure to record what came back never hides the answer',async()=>{
    const port:OpsSentLedgerPort={beginRequest:async()=>{},recordRequest:async()=>{throw Error('disk full');},beginFanout:async()=>{},recordFanout:async()=>{throw Error('disk full');}};
    const {dispatch}=make(port,async(_e,request)=>({ok:true,body:{receipt:receipt(String(request.requestId))}}));
    expect(((await dispatch({operation:'submit',endpointId:id(903),requestId:id(1),text:'빌드해 줘'})).receipt as OpsRequestReceipt).requestId).toBe(id(1));
    expect(((await dispatch({operation:'ask',fanoutId:id(50),question:'질문'})).devices as unknown[]).length).toBe(2);
  });
  test('an unknown submit stays unknown until a read answers; not-found reads as the receiver’s answer; a Windows PC writes nothing',async()=>{
    const {ledger:l}=ledger();let mode:'timeout'|'missing'='timeout';
    const {calls,dispatch}=make(l,async()=>{
      if(mode==='timeout')throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','상대 기기가 제때 답하지 않았습니다.',504);
      return {ok:false,error:OPS_REQUEST_NOT_FOUND_MESSAGE};
    });
    const error=await dispatch({operation:'submit',endpointId:id(903),requestId:id(1),text:'빌드해 줘'}).then(()=>null,e=>e);
    expect(opsRequestFailureOutcome(error)).toBe('unknown');
    let row=(await l.list()).requests[0]!;
    expect([opsSentPhase(row),row.failure?.outcome,opsSentResendable(row)]).toEqual(['unknown','unknown',true]);
    mode='missing';
    await dispatch({operation:'status',endpointId:id(903),requestId:id(1)}).catch(()=>{});
    row=(await l.list()).requests[0]!;
    expect([opsSentPhase(row),row.check?.code]).toEqual(['not-found','OPS_REQUEST_NOT_FOUND']);
    calls.length=0;
    await dispatch({operation:'submit',endpointId:id(902),requestId:id(2),text:'빌드해 줘'}).catch(()=>{});
    expect(calls).toEqual([]);
    expect((await l.list()).requests.map(r=>r.requestId)).toEqual([id(1)]);
  });
  test('a resend of a post that named one device asks that device again, never every device',async()=>{
    const {ledger:l}=ledger();
    const calls:{endpointId:string}[]=[];
    const {dispatch}=make(l,async(endpointId,request)=>{calls.push({endpointId});return {ok:true,body:{receipt:receipt(String(request.requestId),'running')}};});
    await dispatch({operation:'ask',fanoutId:id(80),question:'빌드 번호 알려줘',endpointIds:[id(901)]});
    expect((await l.list()).fanouts[0]!.targets).toEqual([id(901)]);
    calls.length=0;
    // 「같은 질문 다시 보내기」 for the whole post carries no device list (the Mac window and the phone both send it so).
    await dispatch({operation:'ask',fanoutId:id(80),question:'빌드 번호 알려줘'});
    expect(new Set(calls.map(c=>c.endpointId))).toEqual(new Set([id(901)]));
    // A post to everyone keeps asking everyone.
    calls.length=0;
    await dispatch({operation:'ask',fanoutId:id(81),question:'오늘 한 일'});
    expect((await l.list()).fanouts.find(f=>f.fanoutId===id(81))!.targets).toBeUndefined();
    expect(new Set(calls.map(c=>c.endpointId)).size).toBe(2);
  });
  test('an unaddressed resend keeps the first recipients across restart and excludes new or replaced devices',async()=>{
    const {dir,ledger:original}=ledger();
    const calls:{endpointId:string;requestId:unknown;deviceId?:string}[]=[];
    const answer=async(endpointId:string,request:Record<string,unknown>,deviceId?:string)=>{
      calls.push({endpointId,requestId:request.requestId,deviceId});
      return {ok:true,body:{receipt:receipt(String(request.requestId),'running')}};
    };
    let roster=devices;
    const input={operation:'ask',fanoutId:id(86),question:'원래 수신처 확인'};
    await make(original,answer,()=>roster).dispatch(input);
    const first=calls.splice(0);
    expect(first.map(call=>call.endpointId)).toEqual([id(901),id(903)]);
    const newcomer={...devices[0]!,endpointId:id(904),deviceId:'mac4',displayName:'4호'};
    roster=[...devices,newcomer];
    const restarted=make(new OpsSentLedger(dir,key()),answer,()=>roster).dispatch;
    await restarted(input);
    expect(calls.splice(0)).toEqual(first);
    await expect(restarted({...input,endpointIds:[id(904)]})).rejects.toThrow(/처음 보낸 기기/);
    expect(calls).toEqual([]);
    roster=[{...devices[0]!,deviceId:'replacement'},devices[2]!,newcomer];
    await restarted(input);
    expect(calls.splice(0)).toEqual([first[1]!]);
    await restarted({operation:'ask-wait',fanoutId:input.fanoutId,endpointIds:[id(901),id(903)],timeoutMs:0});
    expect(calls.splice(0)).toEqual([first[1]!]);
    expect(first.map(call=>call.deviceId)).toEqual(['mac1','mac3']);
  });
  test('a restarted fan-out reads the same request at a unique successor endpoint without rewriting its original address',async()=>{
    const {dir,ledger:originalLedger}=ledger();
    const original=devices[2]!;
    const replacement={...original,deviceId:'replacement',displayName:'다른 기기'};
    const reconnected={...original,endpointId:id(904)};
    let roster=[original];
    const calls:{endpointId:string;operation:unknown;requestId:string;deviceId?:string}[]=[];
    const answer=async(endpointId:string,request:Record<string,unknown>,deviceId?:string)=>{
      const requestId=String(request.requestId);
      calls.push({endpointId,operation:request.operation,requestId,deviceId});
      return {ok:true,body:{receipt:receipt(requestId,request.operation==='submit'?'running':'completed')}};
    };
    const fanoutId=id(94);
    await make(originalLedger,answer,()=>roster).dispatch({operation:'ask',fanoutId,question:'기존 요청 결과를 확인해 줘'});
    const first=calls.splice(0);
    expect(first).toMatchObject([{endpointId:original.endpointId,deviceId:original.deviceId,operation:'submit'}]);
    const {requestId}=first[0]!;
    const l=new OpsSentLedger(dir,key());
    const restarted=make(l,answer,()=>roster).dispatch;
    const read=(endpointId=original.endpointId)=>restarted({operation:'ask-wait',fanoutId,endpointIds:[endpointId],timeoutMs:0});

    roster=[replacement];
    expect(await read()).toMatchObject({devices:[{deviceId:original.deviceId,requestId,error:{code:'OPS_REQUEST_TARGET'}}]});
    expect(calls).toEqual([]);

    roster=[replacement,reconnected,{...reconnected,endpointId:id(905)}];
    expect(await read()).toMatchObject({devices:[{deviceId:original.deviceId,requestId,error:{code:'OPS_REQUEST_TARGET'}}]});
    expect(calls).toEqual([]);

    roster=[replacement,reconnected];
    expect(await read(reconnected.endpointId)).toMatchObject({devices:[{error:{code:'OPS_REQUEST_TARGET'}}]});
    expect(calls).toEqual([]);
    expect(await read()).toMatchObject({
      answered:1,waitAgain:false,devices:[{endpointId:original.endpointId,deviceId:original.deviceId,requestId,
        receipt:{requestId,state:'completed'}}],
    });
    expect(calls).toEqual([{endpointId:reconnected.endpointId,deviceId:original.deviceId,requestId,operation:'status'}]);
    expect((await l.list()).fanouts[0]?.devices).toMatchObject([{endpointId:original.endpointId,requestId,receipt:{state:'completed'}}]);
  });
  test('a resend that originally had no eligible recipients stays empty',async()=>{
    const {ledger:l}=ledger();let roster=[devices[1]!];
    const {dispatch,calls}=make(l,async(_endpoint,request)=>({ok:true,body:{receipt:receipt(String(request.requestId),'running')}}),()=>roster);
    const input={operation:'ask',fanoutId:id(87),question:'비어 있는 질문'};
    await dispatch(input);
    roster=[...devices];
    await dispatch(input);
    expect(calls).toEqual([]);
  });
  test('legacy resends use recorded recipient identities and cannot adopt an unfinished empty row',async()=>{
    const {ledger:l}=ledger();
    const calls:string[]=[];
    const {dispatch}=make(l,async(endpointId,request)=>{
      calls.push(endpointId);
      return {ok:true,body:{receipt:receipt(String(request.requestId),'running')}};
    });
    const original={fanoutId:id(88),question:'이전 실행의 질문'};
    await l.beginFanout(original,NOW);
    await expect(dispatch({operation:'ask',...original})).rejects.toThrow(/처음 보낸 기기를 확인할 수 없어/);
    expect(calls).toEqual([]);
    const requestId=deriveFanoutRequestId(original.fanoutId,id(903));
    await l.recordFanout(original.fanoutId,{asked:true,devices:[{
      endpointId:id(903),deviceId:'mac3',displayName:'3호',requestId,receipt:receipt(requestId,'running'),
    }]},NOW);
    await dispatch({operation:'ask',...original});
    expect(calls).toEqual([id(903)]);
  });
  test('an ask-wait whose read fails leaves the device’s unknown submit as it was',async()=>{
    const {ledger:l}=ledger();let mode:'timeout'|'unreached'='timeout';
    const {dispatch}=make(l,async(endpointId,request)=>{
      if(endpointId===id(901)&&request.operation==='submit')throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','상대 기기가 제때 답하지 않았습니다.',504);
      if(endpointId===id(901)&&mode==='unreached')throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_UNREACHED','닿지 않았습니다.',409,'not-sent');
      return {ok:true,body:{receipt:receipt(String(request.requestId),'running')}};
    });
    await dispatch({operation:'ask',fanoutId:id(70),question:'상태 알려줘'});
    mode='unreached';
    const read=await dispatch({operation:'ask-wait',fanoutId:id(70),endpointIds:[id(901)],timeoutMs:0});
    // The caller still sees what this read did …
    expect((read.devices as {error?:{outcome:string}}[])[0]!.error?.outcome).toBe('not-sent');
    // … but the ledger keeps the submit's own outcome, so the window keeps reading the same ID.
    const row=(await l.list()).fanouts[0]!,device=row.devices.find(d=>d.endpointId===id(901))!;
    expect([device.error?.outcome,device.check?.code,opsSentSettled(row)]).toEqual(['unknown','AGENT_DIALOGUE_CONTROL_UNREACHED',false]);
  });
  test('a fan-out is recorded before any device is asked, then per device; its wait merges into the same row',async()=>{
    const {ledger:l}=ledger();let before:unknown,planned:unknown;
    const scope='a'.repeat(64);
    const {dispatch}=make(l,async(_e,request)=>{
      before??=await l.phoneRoomFanout(id(50),scope,NOW);
      planned??=await l.fanoutRecipients(id(50),NOW);
      return {ok:true,body:{receipt:receipt(String(request.requestId),request.operation==='submit'?'running':'completed')}};
    });
    const asked=await dispatch({operation:'ask',fanoutId:id(50),question:'최근 고친 것을 알려줘'},()=>true,undefined,{scope,intent:'b'.repeat(64)});
    expect((before as {question:string}).question).toBe('최근 고친 것을 알려줘');
    expect((planned as {deviceId:string}[]).map(d=>d.deviceId)).toEqual(['mac1','mac3']);
    expect((asked.devices as {displayName:string}[]).map(d=>d.displayName)).toEqual(['1호','3호']);
    let row=(await l.list()).fanouts[0]!;
    expect([row.asked,row.devices.map(d=>d.receipt?.state),row.skipped.map(s=>s.displayName)]).toEqual([true,['running','running'],['2호']]);
    await dispatch({operation:'ask-wait',fanoutId:id(50),endpointIds:[id(901)],timeoutMs:0});
    row=(await l.list()).fanouts[0]!;
    expect(row.devices.map(d=>[d.displayName,d.receipt?.state])).toEqual([['1호','completed'],['3호','running']]);
    expect(await l.phoneRoomFanout(id(50),scope,NOW)).toEqual(row);
    // Fan-out entries live in the 전체방's row, not in each device's own timeline.
    expect((await l.list({deviceId:'mac1'})).requests).toEqual([]);
  });
});

describe('every page fits the app proxy’s 1 MiB cap (2026-11-08)',()=>{
  const MIB=1024*1024;
  // The sizes the protocol allows: 10,000-byte task text, an 8,000-byte result, 2,000 bytes of evidence, long messages.
  const big=(bytes:number,tag:string)=>(tag+'가'.repeat(Math.floor(bytes/3))).slice(0,Math.floor(bytes/3));
  const longReceipt=(requestId:string)=>receipt(requestId,'completed',{result:big(8_000,'결과'),evidence:big(2_000,'근거'),agent:'claude'});
  test('a full ledger’s summary and budgeted pages stay under the cap; the newest rows are kept and counts read the same',async()=>{
    const {ledger:l}=ledger();
    for(let n=1;n<=200;n++){
      await l.beginRequest({...sent(n,n%2?'mac3':'mac1'),text:big(10_000,'작업'+n)},NOW+n);
      if(n%4)await l.recordRequest(id(n),{receipt:longReceipt(id(n))},NOW+n);
      else await l.recordRequest(id(n),{failure:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',outcome:'unknown',message:big(3_600,'늦음'),at:NOW+n}},NOW+n);
    }
    for(let n=1;n<=50;n++){
      const fanoutId=id(1000+n);
      await l.beginFanout({fanoutId,question:big(9_000,'질문'+n)},NOW+n);
      await l.recordFanout(fanoutId,{asked:true,devices:Array.from({length:8},(_,i)=>{const endpointId=id(2000+i),requestId=deriveFanoutRequestId(fanoutId,endpointId);
        return {endpointId,deviceId:'mac'+i,displayName:i+'호',requestId,receipt:longReceipt(requestId)};}),skipped:[]},NOW+n);
    }
    const whole=await l.list({limit:200});
    // Before 2026-11-08 the room list read this unchanged: far past the cap, so every read failed.
    expect(JSON.stringify(whole).length).toBeGreaterThan(MIB);
    const summary=await l.page({summary:true,limit:200}),summaryBytes=Buffer.byteLength(JSON.stringify(summary));
    expect(summaryBytes).toBeLessThan(MIB);
    expect([summary.requests.length,summary.fanouts.length,summary.more]).toEqual([200,50,undefined]);
    expect(summary.requests.map(opsSentSettled)).toEqual(whole.requests.map(opsSentSettled));
    expect(summary.requests.map(opsSentPhase)).toEqual(whole.requests.map(opsSentPhase));
    expect(summary.fanouts.map(opsSentSettled)).toEqual(whole.fanouts.map(opsSentSettled));
    // The window reads every summary row back; none is dropped as malformed.
    const shown=normalizeOpsSentPage(summary);
    expect([shown.requests.length,shown.fanouts.length]).toEqual([200,50]);
    expect(Array.from(shown.requests[0]!.text).length).toBeLessThanOrEqual(80);
    // A device room and 전체방 read full rows of their own kind, newest first, within the budget.
    const room=await l.page({deviceId:'mac3',kind:'request',limit:100});
    expect(Buffer.byteLength(JSON.stringify(room))).toBeLessThanOrEqual(OPS_SENT_PAGE_BUDGET_BYTES+64);
    expect(room.requests[0]!.requestId).toBe(id(199));
    expect(room.requests[0]!.text).toBe(big(10_000,'작업199'));
    expect([room.more,room.fanouts]).toEqual([true,[]]);
    const hall=await l.page({kind:'fanout',limit:20});
    expect(Buffer.byteLength(JSON.stringify(hall))).toBeLessThan(MIB);
    expect([hall.requests.length,hall.fanouts[0]!.fanoutId,hall.more]).toEqual([0,id(1050),true]);
    expect(hall.fanouts[0]!.devices[0]!.receipt?.result).toBe(longReceipt('x').result);
  },60_000);
});

describe('the window’s reading',()=>{
  test('phases say what a person may do next',()=>{
    const base:OpsSentRequest={kind:'request',...sent(1),createdAt:NOW,updatedAt:NOW};
    const failure=(outcome:'not-sent'|'answered'|'unknown')=>({code:'C',outcome,message:'m',at:NOW});
    expect([opsSentPhase(base),opsSentSettled(base),opsSentResendable(base)]).toEqual(['sending',false,true]);
    expect(opsSentPhase({...base,failure:failure('not-sent')})).toBe('not-sent');
    expect(opsSentPhase({...base,failure:failure('answered')})).toBe('refused');
    expect(opsSentPhase({...base,failure:failure('unknown')})).toBe('unknown');
    const done={...base,receipt:receipt(id(1),'failed',{message:'실패'})};
    expect([opsSentPhase(done),opsSentSettled(done),opsSentResendable(done)]).toEqual(['done',true,false]);
    expect(opsSentPhase({...base,receipt:receipt(id(1),'needs-attention')})).toBe('pending');
    // 「없음」 counts only when read after the last submit attempt ended; an earlier read may have raced that attempt.
    const missing=(at:number)=>({code:'OPS_REQUEST_NOT_FOUND',outcome:'answered' as const,message:'m',at});
    expect(opsSentPhase({...base,check:missing(NOW)})).toBe('not-found');
    expect(opsSentPhase({...base,failure:{...failure('unknown'),at:NOW},check:missing(NOW+1)})).toBe('not-found');
    expect(opsSentPhase({...base,failure:{...failure('unknown'),at:NOW+1},check:missing(NOW)})).toBe('unknown');
  });
  test('a malformed row is dropped, not shown half-read',()=>{
    const good={kind:'request',...sent(1),createdAt:NOW,updatedAt:NOW,receipt:receipt(id(1))};
    const page=normalizeOpsSentPage({requests:[good,{...good,requestId:'nope'},{...good,receipt:{state:'bogus'}},{...good,createdAt:-1}],
      fanouts:[{kind:'fanout',fanoutId:id(50),question:'q',createdAt:NOW,updatedAt:NOW,asked:true,devices:[{endpointId:id(901),deviceId:'mac1',displayName:'1호',requestId:id(51)},{endpointId:'x'}],skipped:[]},{fanoutId:'bad'}]});
    expect(page.requests.map(r=>[r.requestId,!!r.receipt])).toEqual([[id(1),true],[id(1),false]]);
    expect(page.fanouts.map(f=>[f.fanoutId,f.devices.length,f.asked])).toEqual([[id(50),1,true]]);
  });
  test('the ops-ledger query takes a device, a page size, one kind, the summary flag and the shown rev only',()=>{
    expect(opsSentLedgerQuery({operation:'ops-ledger'})).toEqual({});
    expect(opsSentLedgerQuery({operation:'ops-ledger',deviceId:'mac3',limit:50})).toEqual({deviceId:'mac3',limit:50});
    expect(opsSentLedgerQuery({operation:'ops-ledger',deviceId:'mac3',kind:'request'})).toEqual({deviceId:'mac3',kind:'request'});
    expect(opsSentLedgerQuery({operation:'ops-ledger',kind:'fanout',summary:true})).toEqual({kind:'fanout',summary:true});
    expect(opsSentLedgerQuery({operation:'ops-ledger',kind:'fanout',rev:'a'.repeat(64)})).toEqual({kind:'fanout',rev:'a'.repeat(64)});
    for(const bad of [{operation:'ops-ledger',deviceId:''},{operation:'ops-ledger',rev:'A'.repeat(64)},{operation:'ops-ledger',rev:'a'},{operation:'ops-ledger',limit:0},{operation:'ops-ledger',limit:201},{operation:'ops-ledger',extra:1},
      {operation:'ops-ledger',kind:'chat'},{operation:'ops-ledger',kind:'fanout',deviceId:'mac3'},{operation:'ops-ledger',summary:false},null,[]])
      expect(()=>opsSentLedgerQuery(bad)).toThrow();
  });
  test('the sidecar wires the ledger into the one dispatch and serves it on the UI-only control route',()=>{
    const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    expect(source).toContain('const opsSentLedger=new OpsSentLedger(APP_DATA_DIR);');
    const dependencies=source.match(/^const opsRequestDispatchDeps=\{[\s\S]*?\};$/m)?.[0];
    expect(dependencies).toContain('devices:()=>agentDialogueHost.controlDevicesForOps()');
    expect(dependencies).toContain('ledger:opsSentLedger');
    const route=source.indexOf("url.pathname==='/api/agent-dialogue/control'"),ledgerRoute=source.indexOf("body.operation==='ops-ledger'");
    expect(route).toBeGreaterThan(0);
    expect(ledgerRoute).toBeGreaterThan(route);
    // Behind the same UI-only gate as every other operation of that route.
    expect(source.slice(route,ledgerRoute)).toContain('isRemoteControlManagementRequest(req,requestOrigin)');
  });
});

test('a request an AI sent through the OPS tools keeps that on its row and is drawn as an AI\'s, not the person\'s (persona audit P7)', async () => {
  const {deviceChatTurn} = await import('../src/agentstozRoomsTimeline');
  const {dir, ledger: store} = ledger();
  await store.beginRequest({...sent(31), sentBy: 'ai'}, NOW);
  await store.beginRequest(sent(32), NOW);
  const rows = (await new OpsSentLedger(dir, key()).list()).requests;
  const ai = rows.find(row => row.requestId === id(31))!, person = rows.find(row => row.requestId === id(32))!;
  expect(ai.sentBy).toBe('ai');
  expect(person.sentBy).toBeUndefined();
  expect(deviceChatTurn(ai, NOW, {deviceName: '3호'}).mine.by).toBe('ai');
  expect(deviceChatTurn(person, NOW, {deviceName: '3호'}).mine.by).toBe('person');
});
