import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EXTERNAL_AI_SERVICES,type ExternalAiKeyState} from '../src/external-ai/protocol';
import {ExternalAiKeyring,KeychainHold,externalAiLabelProblem,newKeyId,type ExternalAiSecrets} from '../src/external-ai/keyring';
import {ExternalAiRequestError} from '../src/external-ai/errors';

// Keys live only in the keychain (faked here); keys.json holds no fragment of any key (외부 AI 서비스 스위치 R1).
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const appData=()=>{const d=mkdtempSync(join(tmpdir(),'ext-ai-keys-'));dirs.push(d);return d;};
const K1='tvly-FAKE-TEST-KEY-000000000000000000';
const K2='tvly-FAKE-TEST-KEY-111111111111111111';
const fakeKey=(i:number)=>`tvly-FAKE-TEST-KEY-${String(i).padStart(18,'0')}`;
const JEV1='FAKE_JEV_TEST_KEY_aaaaaaaaaaaaaaaaaaaa';
const JEV2='FAKE_JEV_TEST_KEY_bbbbbbbbbbbbbbbbbbbb';

type Hook=(op:'get'|'set'|'delete',service:string,id:string,value?:string)=>Promise<void>|void;
function fakeSecrets(hook?:Hook){
  const store=new Map<string,string>();const calls:string[]=[];
  const secrets:ExternalAiSecrets={
    async get(s,id){calls.push(`get ${id}`);await hook?.('get',s,id);return store.get(`${s}/${id}`)??null;},
    async set(s,id,v){calls.push(`set ${id}`);await hook?.('set',s,id,v);store.set(`${s}/${id}`,v);if(store.get(`${s}/${id}`)!==v)throw Error('readback');},
    async delete(s,id){calls.push(`delete ${id}`);await hook?.('delete',s,id);store.delete(`${s}/${id}`);},
  };
  return {secrets,store,calls};
}
function states(){
  const m=new Map<string,ExternalAiKeyState>();
  return {m,sink:{markKey:async(id:string,s:ExternalAiKeyState)=>{m.set(id,s);},forgetKey:async(id:string)=>{m.delete(id);}}};
}
function ring(o:{dir?:string;service?:'tavily'|'jev';secrets?:ExternalAiSecrets;hold?:KeychainHold;now?:()=>number;readDeadlineMs?:number;writeDeadlineMs?:number}={}){
  const dir=o.dir??appData();const f=fakeSecrets();const st=states();
  const r=new ExternalAiKeyring({appDataDir:dir,spec:EXTERNAL_AI_SERVICES[o.service??'tavily'],secrets:o.secrets??f.secrets,
    hold:o.hold??new KeychainHold(),states:st.sink,now:o.now,readDeadlineMs:o.readDeadlineMs,writeDeadlineMs:o.writeDeadlineMs});
  return {r,dir,fake:f,states:st};
}
async function refused(p:Promise<unknown>,code:string){
  try{await p;}catch(e){expect(e).toBeInstanceOf(ExternalAiRequestError);expect((e as ExternalAiRequestError).code as string).toBe(code);return e as Error;}
  throw Error('expected a refusal');
}
const keysFile=(dir:string,s='tavily')=>join(dir,'external-ai',s,'keys.json');
const never=()=>new Promise<never>(()=>{});

test('a wrong shape is refused before any keychain call, and the error echoes nothing',async()=>{
  const {r,fake}=ring();
  const input='tvly-short';
  const e=await refused(r.add({key:input,label:'회사',expectedRevision:(await r.list()).revision}),'EXT_AI_KEY_SHAPE');
  expect(e.message.includes(input)).toBe(false);expect(e.message.includes('short')).toBe(false);
  expect(fake.calls).toEqual([]);
});

test('add writes a pending row before the keychain set, then marks it active and unchecked',async()=>{
  let seen:any=null;const dir=appData();
  const f=fakeSecrets((op)=>{if(op==='set')seen=JSON.parse(readFileSync(keysFile(dir),'utf8'));});
  const {r,states:st}=ring({dir,secrets:f.secrets});
  const before=(await r.list()).revision;
  const {keyId,revision}=await r.add({key:K1,label:'회사',expectedRevision:before});
  expect(keyId).toMatch(/^xk_[0-9a-f]{16}$/);
  expect(seen.keys).toEqual([expect.objectContaining({keyId,phase:'pending'})]);
  const list=await r.list();
  expect(list.revision).toBe(revision);
  expect(list.keys).toEqual([{keyId,label:'회사',monthlyCap:1000,addedAt:expect.any(String),phase:'active'}]);
  expect(st.m.get(keyId)).toBe('unchecked');
  expect(f.store.get(`com.agentstoz.ext-ai.tavily.v1/${keyId}`)).toBe(K1);
});

test('a failed readback deletes the secret and drops the row',async()=>{
  const f=fakeSecrets((op)=>{if(op==='set')throw Error('readback mismatch');});
  const {r}=ring({secrets:f.secrets});
  await refused(r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision}),'EXT_AI_KEYCHAIN_UNAVAILABLE');
  expect((await r.list()).keys).toEqual([]);
  expect(f.calls.some(c=>c.startsWith('delete '))).toBe(true);
  expect([...f.store.keys()]).toEqual([]);
});

test('duplicates are refused; the duplicate check reads the keychain only on add',async()=>{
  const {r,fake}=ring();
  await r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision});
  fake.calls.length=0;
  await refused(r.add({key:K1,label:'b',expectedRevision:(await r.list()).revision}),'EXT_AI_KEY_DUPLICATE');
  expect(fake.calls.filter(c=>c.startsWith('get')).length).toBe(1);
  fake.calls.length=0;
  const list=await r.list();
  await r.reorder({keyIds:list.keys.map(k=>k.keyId),expectedRevision:list.revision});
  await r.update({keyId:list.keys[0]!.keyId,label:'새 이름',expectedRevision:(await r.list()).revision});
  expect(fake.calls).toEqual([]);
});

test('Tavily takes at most 8 keys and Jev 1',async()=>{
  const {r}=ring();
  for(let i=0;i<8;i++)await r.add({key:fakeKey(i),label:`k${i}`,expectedRevision:(await r.list()).revision});
  await refused(r.add({key:fakeKey(9),label:'k9',expectedRevision:(await r.list()).revision}),'EXT_AI_KEY_LIMIT');
  const jev=ring({service:'jev'}).r;
  await jev.add({key:JEV1,label:'jev',expectedRevision:(await jev.list()).revision});
  await refused(jev.add({key:JEV2,label:'jev2',expectedRevision:(await jev.list()).revision}),'EXT_AI_KEY_LIMIT');
});

test('reorder takes only an exact permutation, and a stale revision is refused everywhere',async()=>{
  const {r}=ring();
  const a=(await r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision})).keyId;
  const b=(await r.add({key:K2,label:'b',expectedRevision:(await r.list()).revision})).keyId;
  const rev=(await r.list()).revision;
  for(const keyIds of [[a],[a,b,b],[a,b,newKeyId()],[a,a]])await refused(r.reorder({keyIds,expectedRevision:rev}),'EXT_AI_REQUEST_INVALID');
  await r.reorder({keyIds:[b,a],expectedRevision:rev});
  expect((await r.list()).keys.map(k=>k.keyId)).toEqual([b,a]);
  await refused(r.reorder({keyIds:[a,b],expectedRevision:rev}),'EXT_AI_REVISION_CHANGED');
  await refused(r.remove({keyId:a,expectedRevision:rev}),'EXT_AI_REVISION_CHANGED');
  await refused(r.update({keyId:a,label:'x',expectedRevision:rev}),'EXT_AI_REVISION_CHANGED');
  await refused(r.add({key:fakeKey(5),label:'c',expectedRevision:rev}),'EXT_AI_REVISION_CHANGED');
  const {revision}=await r.remove({keyId:a,expectedRevision:(await r.list()).revision});
  expect((await r.list()).revision).toBe(revision);
  expect((await r.list()).keys.map(k=>k.keyId)).toEqual([b]);
});

test('a removing or pending row left by a keychain hiccup does not block a reorder of the keys the view lists',async()=>{
  let failDelete=false;
  const f=fakeSecrets((op)=>{if(op==='delete'&&failDelete)throw Error('keychain hiccup');});
  const {r}=ring({secrets:f.secrets});
  const a=(await r.add({key:fakeKey(1),label:'a',expectedRevision:(await r.list()).revision})).keyId;
  const b=(await r.add({key:fakeKey(2),label:'b',expectedRevision:(await r.list()).revision})).keyId;
  const c=(await r.add({key:fakeKey(3),label:'c',expectedRevision:(await r.list()).revision})).keyId;
  failDelete=true;
  await refused(r.remove({keyId:b,expectedRevision:(await r.list()).revision}),'EXT_AI_KEYCHAIN_UNAVAILABLE');
  expect((await r.list()).keys.map(k=>k.phase)).toEqual(['active','removing','active']);
  // The view (and so the screen) lists only the active keys: a reorder names exactly those.
  const rev=(await r.list()).revision;
  await r.reorder({keyIds:[c,a],expectedRevision:rev});
  const after=(await r.list()).keys;
  expect(after.map(k=>k.keyId)).toEqual([c,a,b]);
  expect(after.map(k=>k.phase)).toEqual(['active','active','removing']);
  // The hidden row cannot be named, and the active set must still be complete.
  const rev2=(await r.list()).revision;
  for(const keyIds of [[c,a,b],[c],[b,a]])await refused(r.reorder({keyIds,expectedRevision:rev2}),'EXT_AI_REQUEST_INVALID');
});

test('keys.json carries no fragment, length or hash of any key',async()=>{
  const {r,dir}=ring();
  await r.add({key:K1,label:'회사',expectedRevision:(await r.list()).revision});
  await r.add({key:K2,label:'개인',expectedRevision:(await r.list()).revision});
  const text=readFileSync(keysFile(dir),'utf8');
  for(const key of [K1,K2])for(let i=0;i+4<=key.length;i++){
    const slice=key.slice(i,i+4);
    if(/^[0-9]+$/.test(slice)||/^[0-9a-f]{4}$/.test(slice))continue; // digits and hex also make up ids, revisions and times
    expect(text.includes(slice)).toBe(false);
  }
  expect(text).not.toMatch(/hash|fingerprint|tail|length|tvly/i);
});

test('a throwing keychain is read once per episode, then held with no timer until a check, arm or add-key',async()=>{
  let mode:'throw'|'ok'='ok';let clock=1_000_000;
  const f=fakeSecrets((op)=>{if(op==='get'&&mode==='throw')throw Error('locked');});
  const hold=new KeychainHold();
  const {r}=ring({secrets:f.secrets,hold,now:()=>clock});
  const {keyId}=await r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision});
  f.calls.length=0;mode='throw';
  const signal=new AbortController().signal;
  expect(await r.read(keyId,signal)).toEqual({ok:false,reason:'unavailable'});
  for(let i=0;i<3;i++)expect(await r.read(keyId,signal)).toEqual({ok:false,reason:'held'});
  expect(f.calls.filter(c=>c.startsWith('get'))).toHaveLength(1);
  clock+=3_600_000;
  expect(await r.read(keyId,signal)).toEqual({ok:false,reason:'held'});
  expect(hold.held()).toBe(true);
  mode='ok';hold.clear('check');
  expect(await r.read(keyId,signal)).toEqual({ok:true,key:K1});
});

test('a keychain that never answers is held at the deadline, and its late answer is ignored',async()=>{
  let release:(()=>void)|null=null;let stall=false;
  const f=fakeSecrets(async(op)=>{if(op==='get'&&stall)await new Promise<void>(res=>{release=res;});});
  const hold=new KeychainHold();
  const {r}=ring({secrets:f.secrets,hold,readDeadlineMs:30});
  const {keyId}=await r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision});
  f.calls.length=0;stall=true;
  const signal=new AbortController().signal;
  expect(await r.read(keyId,signal)).toEqual({ok:false,reason:'unavailable'});
  expect(hold.held()).toBe(true);
  (release as unknown as ()=>void)();await Bun.sleep(5);
  expect(hold.held()).toBe(true);
  expect(await r.read(keyId,signal)).toEqual({ok:false,reason:'held'});
  expect(f.calls.filter(c=>c.startsWith('get'))).toHaveLength(1);
});

test('a missing item marks only that key missing, with no hold; an aborted read holds nothing',async()=>{
  const hold=new KeychainHold();
  const {r,fake,states:st}=ring({hold});
  const {keyId}=await r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision});
  fake.store.clear();
  expect(await r.read(keyId,new AbortController().signal)).toEqual({ok:false,reason:'missing'});
  expect(st.m.get(keyId)).toBe('missing');expect(hold.held()).toBe(false);
  const c=new AbortController();c.abort();
  expect(await r.read(keyId,c.signal)).toEqual({ok:false,reason:'unavailable'});
  expect(hold.held()).toBe(false);
});

test('the hold is shared: a Jev keychain failure holds Tavily reads too',async()=>{
  const dir=appData();const hold=new KeychainHold();let fail=false;
  const f=fakeSecrets((op,s)=>{if(op==='get'&&fail&&s.includes('jev'))throw Error('locked');});
  const jev=ring({dir,service:'jev',secrets:f.secrets,hold}).r;
  const tav=ring({dir,service:'tavily',secrets:f.secrets,hold}).r;
  const j=(await jev.add({key:JEV1,label:'j',expectedRevision:(await jev.list()).revision})).keyId;
  const t=(await tav.add({key:K1,label:'t',expectedRevision:(await tav.list()).revision})).keyId;
  fail=true;f.calls.length=0;
  expect((await jev.read(j,new AbortController().signal)).ok).toBe(false);
  expect(await tav.read(t,new AbortController().signal)).toEqual({ok:false,reason:'held'});
  expect(f.calls.filter(c=>c.startsWith('get'))).toHaveLength(1);
});

test('add-key and set-key refuse a label that looks like a key, echo nothing and never store it',async()=>{
  const {r,dir}=ring();
  const sliceLabel=`이름 ${K2.slice(10,18)}`;
  for(const [label,key] of [[K2,K1],['tvly-FAKE-TEST-KEY-0000',K1],['abcdefghijklmnopqrstu',K1],[sliceLabel,K2]] as const){
    const e=await refused(r.add({key,label,expectedRevision:(await r.list()).revision}),'EXT_AI_REQUEST_INVALID');
    expect(e.message).toBe('이름에 키처럼 보이는 글자가 있습니다.');
  }
  expect(existsSync(keysFile(dir))?readFileSync(keysFile(dir),'utf8'):'').not.toContain('FAKE');
  const {keyId}=await r.add({key:K1,label:'회사',expectedRevision:(await r.list()).revision});
  for(const label of [K2,'tvly-FAKE-TEST-KEY-0000','abcdefghijklmnopqrstu']){
    const e=await refused(r.update({keyId,label,expectedRevision:(await r.list()).revision}),'EXT_AI_REQUEST_INVALID');
    expect(e.message).toBe('이름에 키처럼 보이는 글자가 있습니다.');
  }
  expect(readFileSync(keysFile(dir),'utf8')).not.toMatch(/FAKE|abcdefghij/);
  expect(externalAiLabelProblem('회사 키 1',null)).toBe(false);
  expect(externalAiLabelProblem('personal',K1)).toBe(false);
});

test('cleanup never touches an add that is still storing; the lock is free meanwhile; stale rows go after 5 minutes',async()=>{
  let clock=Date.UTC(2026,11,8);let gate:(()=>void)|null=null;let block=false;
  const f=fakeSecrets(async(op)=>{if(op==='set'&&block)await new Promise<void>(res=>{gate=res;});});
  const {r}=ring({secrets:f.secrets,now:()=>clock});
  await r.add({key:K2,label:'other',expectedRevision:(await r.list()).revision});
  block=true;
  const adding=r.add({key:K1,label:'new',expectedRevision:(await r.list()).revision});
  await Bun.sleep(10);
  const pending=(await r.list()).keys.find(k=>k.phase==='pending')!;
  expect(pending).toBeTruthy();
  clock+=10*60_000; // even an old-looking row is kept while it is in flight
  await r.cleanupPending();
  expect((await r.list()).keys.find(k=>k.keyId===pending.keyId)?.phase).toBe('pending');
  const list=await r.list();
  // The lock is free meanwhile: a reorder (of the active keys the view lists) goes through; the pending row stays last.
  await r.reorder({keyIds:list.keys.filter(k=>k.phase==='active').map(k=>k.keyId),expectedRevision:list.revision});
  expect((await r.list()).keys.at(-1)?.keyId).toBe(pending.keyId);
  block=false;(gate as unknown as ()=>void)();
  await adding;
  expect((await r.list()).keys.find(k=>k.keyId===pending.keyId)?.phase).toBe('active');
});

test('a set past its deadline is refused, leaves a pending row, and only cleanup after 5 minutes removes it',async()=>{
  let clock=Date.UTC(2026,11,8);let late:(()=>void)|null=null;
  const f=fakeSecrets(async(op)=>{if(op==='set')await new Promise<void>(res=>{late=res;});});
  const {r}=ring({secrets:f.secrets,now:()=>clock,writeDeadlineMs:30});
  await refused(r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision}),'EXT_AI_KEYCHAIN_UNAVAILABLE');
  expect((await r.list()).keys.map(k=>k.phase)).toEqual(['pending']);
  await r.list();await r.read((await r.list()).keys[0]!.keyId,new AbortController().signal);
  expect((await r.list()).keys).toHaveLength(1);
  (late as unknown as ()=>void)();await Bun.sleep(5); // the late success is ignored: still pending
  expect((await r.list()).keys.map(k=>k.phase)).toEqual(['pending']);
  clock+=4*60_000;await r.cleanupPending();
  expect((await r.list()).keys).toHaveLength(1);
  clock+=2*60_000;await r.cleanupPending();
  expect((await r.list()).keys).toEqual([]);
  expect([...f.store.keys()]).toEqual([]);
});

test('a delete past its deadline is refused and keeps the row out of use',async()=>{
  let slow=false;
  const f=fakeSecrets(async(op)=>{if(op==='delete'&&slow)await never();});
  const {r}=ring({secrets:f.secrets,writeDeadlineMs:30});
  const {keyId}=await r.add({key:K1,label:'a',expectedRevision:(await r.list()).revision});
  slow=true;
  await refused(r.remove({keyId,expectedRevision:(await r.list()).revision}),'EXT_AI_KEYCHAIN_UNAVAILABLE');
  expect((await r.list()).keys.map(k=>k.phase)).toEqual(['removing']);
  expect(await r.read(keyId,new AbortController().signal)).toEqual({ok:false,reason:'missing'});
});
