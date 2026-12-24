import {afterAll,afterEach,beforeEach,describe,expect,test} from 'bun:test';
import {createCipheriv,randomUUID,scryptSync} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {decryptDeviceKeyBackup,deviceKeyBackupAad,encryptDeviceKeyBackup,KEY_BACKUP_UNREADABLE_TEXT,type DeviceKeyBackupEntry,type DeviceKeyBackupHeader} from '../src/deviceKeyBackupCrypto';
import {deviceKeyBackupProof,DeviceKeyBackupProofVerifier} from '../src/deviceKeyBackupProof';
import {createDeviceKeyBackupHost,DEVICE_KEY_BACKUP_PATH,DeviceKeyWriteError,handleDeviceKeyBackupRequest,type DeviceKeyBackupSource,type DeviceKeyBackupStoredEntry} from '../src/deviceKeyBackupHost';
import {DEVICE_KEY_BACKUP_SOURCE_IDS,type DeviceKeyBackupSourceId} from '../src/deviceKeyBackupCatalog';
import {bunSingleSecret,externalAiKeySource,geminiKeySource,katKeySource,voiceKeySource} from '../src/deviceKeyBackupSources';
import {GEMINI_VOICE_AES_KEYCHAIN} from '../src/geminiVoiceSettingsHost';
import {keychainItemState,keychainModificationDate} from '../src/keychainItemAttributes';

// Fake values only: shaped like keys, never real ones. Tests never touch the real keychain or app data.
const TAVILY='tvly-'+'T'.repeat(30),VOICE='sk'+'V'.repeat(40),KAT='kat_'+'K'.repeat(30),GH='ghp_'+'G'.repeat(36);
const SECRETS=[TAVILY,VOICE,KAT,GH];
const PASS='correct horse battery';
const FAST={name:'scrypt',N:2**14,r:8,p:1,keyLength:32} as const;
const roots:string[]=[];
const tempRoot=()=>{const d=mkdtempSync(join(tmpdir(),'agentstoz-key-backup-'));roots.push(d);return d;};
afterAll(()=>{for(const d of roots)rmSync(d,{recursive:true,force:true});});

/** Everything written to the console or stdout/stderr while a test runs. */
let captured:string[]=[];
const originals={log:console.log,warn:console.warn,error:console.error,info:console.info,debug:console.debug,out:process.stdout.write,err:process.stderr.write};
beforeEach(()=>{
  captured=[];
  const grab=(...a:unknown[])=>{captured.push(a.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' '));};
  console.log=grab;console.warn=grab;console.error=grab;console.info=grab;console.debug=grab;
  process.stdout.write=((chunk:unknown)=>{captured.push(String(chunk));return true;}) as typeof process.stdout.write;
  process.stderr.write=((chunk:unknown)=>{captured.push(String(chunk));return true;}) as typeof process.stderr.write;
});
afterEach(()=>{
  console.log=originals.log;console.warn=originals.warn;console.error=originals.error;console.info=originals.info;console.debug=originals.debug;
  process.stdout.write=originals.out;process.stderr.write=originals.err;
  const all=captured.join('\n');
  for(const secret of [...SECRETS,PASS])expect(all.includes(secret)).toBe(false);
});

const entries:DeviceKeyBackupEntry[]=[
  {source:'ext-ai.tavily',name:'업무용 검색',value:TAVILY,meta:{monthlyCap:1000}},
  {source:'voice.openai',name:'OpenAI Realtime',value:VOICE},
];

describe('인증키 백업 파일 암호화',()=>{
  test('round trip: the file opens with its passphrase and gives back the same keys',async()=>{
    const text=await encryptDeviceKeyBackup({entries,passphrase:PASS,createdSeat:'3호',now:new Date('2026-12-12T01:02:03.004Z'),kdf:FAST});
    const opened=await decryptDeviceKeyBackup(text,PASS);
    expect(opened.header.createdSeat).toBe('3호');
    expect(opened.header.createdAt).toBe('2026-12-12T01:02:03.004Z');
    expect(opened.header.kdf).toEqual({...FAST});
    expect(opened.payload.credentials).toEqual(entries);
    expect(opened.payload.browserLogins).toEqual({sectionVersion:0,status:'reserved',entries:[]});
  });

  test('the file records version, KDF parameters, salt, nonce, seat and time — and hides every name and value',async()=>{
    const text=await encryptDeviceKeyBackup({entries,passphrase:PASS,createdSeat:'3호',now:new Date(),kdf:FAST});
    const file=JSON.parse(text);
    expect(Object.keys(file).sort()).toEqual(['cipher','ciphertext','createdAt','createdSeat','format','kdf','nonce','salt','tag','version']);
    expect(file.version).toBe(1);expect(file.cipher).toBe('aes-256-gcm');
    expect(Buffer.from(file.salt,'base64')).toHaveLength(16);expect(Buffer.from(file.nonce,'base64')).toHaveLength(12);
    for(const hidden of ['업무용 검색','OpenAI Realtime','ext-ai.tavily','voice.openai','monthlyCap',TAVILY,VOICE,PASS])expect(text.includes(hidden)).toBe(false);
    // The app's default is the recorded scrypt N=2^17, r=8, p=1.
    const real=JSON.parse(await encryptDeviceKeyBackup({entries,passphrase:PASS,createdSeat:null,now:new Date()}));
    expect(real.kdf).toEqual({name:'scrypt',N:131072,r:8,p:1,keyLength:32});
  });

  test('a wrong passphrase and a changed byte give the same refusal, without the value or the passphrase',async()=>{
    const text=await encryptDeviceKeyBackup({entries,passphrase:PASS,createdSeat:null,now:new Date(),kdf:FAST});
    const refusal=async(t:string,p:string)=>{try{await decryptDeviceKeyBackup(t,p);return null;}catch(e){return e as {code:string;message:string};}};
    const wrong=await refusal(text,'correct horse battery!');
    expect(wrong?.code).toBe('KEY_BACKUP_UNREADABLE');expect(wrong?.message).toBe(KEY_BACKUP_UNREADABLE_TEXT);
    const file=JSON.parse(text);
    const flip=(b64:string)=>{const b=Buffer.from(b64,'base64');b[0]=b[0]!^1;return b.toString('base64');};
    for(const changed of [{...file,ciphertext:flip(file.ciphertext)},{...file,tag:flip(file.tag)},{...file,createdSeat:'1호'},{...file,createdAt:'2020-01-01T00:00:00.000Z'},{...file,salt:flip(file.salt)}]){
      const e=await refusal(JSON.stringify(changed),PASS);
      expect(e?.code).toBe('KEY_BACKUP_UNREADABLE');
      for(const secret of [TAVILY,VOICE,PASS])expect(String(e?.message)).not.toContain(secret);
    }
    expect((await refusal('{"format":"something-else"}',PASS))?.code).toBe('KEY_BACKUP_FILE_INVALID');
    expect((await refusal(JSON.stringify({...file,version:2}),PASS))?.code).toBe('KEY_BACKUP_VERSION_UNSUPPORTED');
    // A crafted file cannot make the sidecar allocate gigabytes for scrypt.
    expect((await refusal(JSON.stringify({...file,kdf:{...file.kdf,N:2**24}}),PASS))?.code).toBe('KEY_BACKUP_FILE_INVALID');
  });

  test('v1 keeps browser logins as a reserved, empty section: a file carrying some is refused, not silently dropped',async()=>{
    const header:DeviceKeyBackupHeader={format:'agentstoz-device-key-backup',version:1,kdf:{...FAST},salt:Buffer.alloc(16,1).toString('base64'),
      cipher:'aes-256-gcm',nonce:Buffer.alloc(12,2).toString('base64'),createdSeat:null,createdAt:new Date().toISOString()};
    const key=scryptSync(PASS,Buffer.from(header.salt,'base64'),32,{N:FAST.N,r:8,p:1});
    const cipher=createCipheriv('aes-256-gcm',key,Buffer.from(header.nonce,'base64'));cipher.setAAD(deviceKeyBackupAad(header));
    const plain=JSON.stringify({payloadVersion:1,credentials:[],browserLogins:{sectionVersion:1,status:'included',entries:[{origin:'https://example.com'}]}});
    const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
    const text=JSON.stringify({...header,ciphertext:ciphertext.toString('base64'),tag:cipher.getAuthTag().toString('base64')});
    await expect(decryptDeviceKeyBackup(text,PASS)).rejects.toMatchObject({code:'KEY_BACKUP_BROWSER_LOGINS_UNSUPPORTED'});
  });

  test('the owner proof matches the vector the Rust side signs (src-tauri/src/device_key_backup.rs)',()=>{
    const json=JSON.stringify({passphrase:PASS});
    expect(deviceKeyBackupProof(Buffer.alloc(32,7),'export',1_700_000_000_000,'00ff00ff00ff00ff00ff00ff00ff00ff',json))
      .toBe(readFileSync(join(import.meta.dir,'fixtures','device-key-backup-proof.txt'),'utf8').trim());
  });
});

/**
 * An in-memory store per source; `failNext` makes the next write fail or end with an unknown outcome. Each key carries a
 * change marker the way the real stores do (a new revision on every write); `markerless` sources answer null.
 */
type FakeEntry=DeviceKeyBackupStoredEntry&{marker?:string|null;missing?:boolean};
function fakeSources(initial:Partial<Record<DeviceKeyBackupSourceId,FakeEntry[]>>){
  let revision=0;
  const stamp=(e:FakeEntry):FakeEntry=>({...e,marker:e.marker===undefined?`rev-${++revision}`:e.marker});
  const stores=new Map<DeviceKeyBackupSourceId,FakeEntry[]>(DEVICE_KEY_BACKUP_SOURCE_IDS.map(id=>[id,(initial[id]??[]).map(stamp)]));
  const writes:{source:string;name:string;mode:string}[]=[];
  const failNext=new Map<DeviceKeyBackupSourceId,'failed'|'unknown'|'throw'>();
  let gate:Promise<void>|null=null;
  const sources:DeviceKeyBackupSource[]=DEVICE_KEY_BACKUP_SOURCE_IDS.map(id=>({
    id,
    async inventory(){return stores.get(id)!.map(e=>({name:e.name,marker:e.marker??null,...(e.missing?{missing:true}:{})}));},
    async read(){return stores.get(id)!.filter(e=>!e.missing).map(e=>({name:e.name,value:e.value,...(e.meta?{meta:e.meta}:{}),marker:e.marker??null}));},
    async write(entry,mode){
      writes.push({source:id,name:entry.name,mode});
      if(gate)await gate;
      const fail=failNext.get(id);
      if(fail){failNext.delete(id);if(fail==='throw')throw new Error(`store said ${entry.value}`);throw new DeviceKeyWriteError(fail,'FAKE_'+fail.toUpperCase());}
      const list=stores.get(id)!;
      if(list.some(e=>e.value===entry.value))return 'already';
      if(mode==='replace')stores.set(id,[...list.filter(e=>e.name!==entry.name),stamp({...entry})]);else list.push(stamp({...entry}));
      return 'written';
    },
  }));
  /** Replaces a key's value under the same name: the store gives it a new marker, as a real rotation does. */
  const rotate=(id:DeviceKeyBackupSourceId,name:string,value:string)=>{const list=stores.get(id)!;const i=list.findIndex(e=>e.name===name);list[i]=stamp({...list[i]!,value,marker:undefined});};
  return {sources,stores,writes,failNext,rotate,hold(){let open!:()=>void;gate=new Promise(r=>{open=r;});return ()=>{gate=null;open();};}};
}
const OWNER_KEY=Buffer.alloc(32,9);
function harness(initial:Parameters<typeof fakeSources>[0],ownerKey:Buffer|null=OWNER_KEY,o:{now?:()=>Date;platform?:string}={}){
  const appDataDir=tempRoot();
  const fake=fakeSources(initial);
  const host=createDeviceKeyBackupHost({appDataDir,sources:fake.sources,verifier:new DeviceKeyBackupProofVerifier(ownerKey),platform:o.platform??'darwin',kdf:{...FAST},...(o.now?{now:o.now}:{})});
  const responses:string[]=[];
  async function call(op:string,args:Record<string,unknown>,o:{authorized?:boolean;sign?:boolean}={}){
    const argsJson=JSON.stringify(args);
    const body:Record<string,unknown>={op,argsJson};
    if(o.sign){const issuedAt=Date.now(),nonce=randomUUID().replace(/-/g,'');Object.assign(body,{issuedAt,nonce,proof:deviceKeyBackupProof(OWNER_KEY,op,issuedAt,nonce,argsJson)});}
    const response=await handleDeviceKeyBackupRequest(new Request(`http://127.0.0.1:3001${DEVICE_KEY_BACKUP_PATH}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),host,o.authorized??true);
    const text=await response.text();responses.push(text);
    return {status:response.status,body:JSON.parse(text) as Record<string,any>};
  }
  return {appDataDir,host,call,responses,...fake};
}
const OLD={'ext-ai.tavily':[{name:'업무용 검색',value:TAVILY,meta:{monthlyCap:1000}}],'voice.openai':[{name:'OpenAI Realtime',value:VOICE}],
  'call.kat':[{name:'KAT Cloud',value:KAT}],'platform-cli.github':[{name:'회사 GitHub',value:GH}]} as const;

describe('인증키 백업 파일 라우트',()=>{
  test('only the app screen reaches it, and export/import need the owner proof (no MCP, AI or remote path)',async()=>{
    const h=harness(OLD as never);
    const remote=await h.call('status',{},{authorized:false});
    expect(remote.status).toBe(403);expect(remote.body.code).toBe('KEY_BACKUP_FORBIDDEN');
    const unsigned=await h.call('export',{passphrase:PASS});
    expect(unsigned.status).toBe(403);expect(unsigned.body.code).toBe('KEY_BACKUP_OWNER_REQUIRED');
    // A dev server or Windows has no owner key: export is refused even with a well-formed proof.
    const keyless=harness(OLD as never,null);
    expect((await keyless.call('export',{passphrase:PASS},{sign:true})).body.code).toBe('KEY_BACKUP_OWNER_REQUIRED');
    // A proof for one operation does not open another.
    const argsJson=JSON.stringify({passphrase:PASS}),issuedAt=Date.now(),nonce='ab'.repeat(16);
    const response=await handleDeviceKeyBackupRequest(new Request(`http://127.0.0.1:3001${DEVICE_KEY_BACKUP_PATH}`,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({op:'import',argsJson,issuedAt,nonce,proof:deviceKeyBackupProof(OWNER_KEY,'export',issuedAt,nonce,argsJson)})}),h.host,true);
    expect(response.status).toBe(403);
    expect(h.writes).toHaveLength(0);
  });

  test('status shows names counted and present/absent only, and whether the last file holds every key here',async()=>{
    const h=harness(OLD as never);
    const before=await h.call('status',{});
    // Counts only (2026-12-12: plus the compare counts against the last saved file) — never a name, value or marker.
    expect(before.body.sources.find((s:any)=>s.id==='ext-ai.jev')).toEqual({id:'ext-ai.jev',present:false,count:0,missing:0,added:0,changed:0,unverifiable:0});
    expect(before.body.sources.find((s:any)=>s.id==='call.kat')).toEqual({id:'call.kat',present:true,count:1,missing:0,added:1,changed:0,unverifiable:0});
    expect(before.body.lastExport).toBeNull();expect(before.body.needsFile).toBe(true);
    const exported=await h.call('export',{passphrase:PASS,createdSeat:'3호'},{sign:true});
    expect(exported.status).toBe(200);
    expect(exported.body.total).toBe(4);expect(exported.body.fileName).toMatch(/^agentstoz-keys-3호-\d{8}-\d{4}\.agentstoz-keys\.json$/);
    // C-8 (S4): no seat → no seat word in the name (it said 「device」, which read like a seat).
    const seatless=await h.call('export',{passphrase:PASS},{sign:true});
    expect(seatless.body.fileName).toMatch(/^agentstoz-keys-\d{8}-\d{4}\.agentstoz-keys\.json$/);expect(seatless.body.fileName).not.toContain('device');
    // Changed 2026-12-12 (finding A1): an answered export records nothing — the file may never have been saved.
    const unsaved=await h.call('status',{});
    expect(unsaved.body.lastExport).toBeNull();expect(unsaved.body.needsFile).toBe(true);
    expect((await h.call('export-saved',{exportId:exported.body.exportId})).body.recorded).toBe(true);
    const after=await h.call('status',{});
    expect(after.body.lastExport.coversAll).toBe(true);expect(after.body.needsFile).toBe(false);
    // A key added after the file: the file no longer holds everything.
    h.stores.get('ext-ai.jev')!.push({name:'Jev',value:'jev_'+'J'.repeat(30),marker:'rev-jev'});
    expect((await h.call('status',{})).body.needsFile).toBe(true);
    // The local record keeps digests only.
    const record=readFileSync(join(h.appDataDir,'device-key-backup','last-export.json'),'utf8');
    for(const hidden of ['업무용 검색','회사 GitHub','rev-',...SECRETS])expect(record).not.toContain(hidden);
  });

  test('A1: cancel, a failed write or a lost answer records nothing; only the single-use exportId of a saved file does',async()=>{
    let clock=Date.parse('2026-12-12T00:00:00.000Z');
    const h=harness(OLD as never,OWNER_KEY,{now:()=>new Date(clock)});
    const first=await h.call('export',{passphrase:PASS},{sign:true});
    // The person cancelled the save sheet (or the write failed, or the answer never arrived): the screen sends nothing.
    expect((await h.call('status',{})).body).toMatchObject({lastExport:null,needsFile:true});
    // An id nobody answered, and a malformed one, are refused without recording.
    expect((await h.call('export-saved',{exportId:randomUUID()})).body.code).toBe('KEY_BACKUP_EXPORT_UNKNOWN');
    expect((await h.call('export-saved',{exportId:'not-an-id'})).status).toBe(400);
    // Single use.
    expect((await h.call('export-saved',{exportId:first.body.exportId})).status).toBe(200);
    expect((await h.call('export-saved',{exportId:first.body.exportId})).body.code).toBe('KEY_BACKUP_EXPORT_UNKNOWN');
    // Expired after 15 minutes.
    const second=await h.call('export',{passphrase:PASS},{sign:true});
    clock+=15*60_000+1;
    expect((await h.call('export-saved',{exportId:second.body.exportId})).body.code).toBe('KEY_BACKUP_EXPORT_UNKNOWN');
    // Only the app screen reaches it, like every other operation.
    expect((await h.call('export-saved',{exportId:second.body.exportId},{authorized:false})).status).toBe(403);
    for(const text of h.responses)for(const secret of [...SECRETS,PASS])expect(text.includes(secret)).toBe(false);
  });

  test('A2: a value replaced under the same name is 「changed」, a key without a marker is 「cannot tell」 — never ✅ by name alone',async()=>{
    const h=harness({...OLD,'voice.gemini':[{name:'Gemini Live',value:'AIza'+'Q'.repeat(35),marker:null}]} as never);
    const exported=await h.call('export',{passphrase:PASS},{sign:true});
    await h.call('export-saved',{exportId:exported.body.exportId});
    const withMarkerless=await h.call('status',{});
    expect(withMarkerless.body.sources.find((s:any)=>s.id==='voice.gemini')).toMatchObject({count:1,unverifiable:1});
    expect(withMarkerless.body).toMatchObject({needsFile:true,unverifiable:1,changed:0});
    expect(withMarkerless.body.lastExport.coversAll).toBe(false);
    h.stores.set('voice.gemini',[]);
    expect((await h.call('status',{})).body).toMatchObject({needsFile:false,unverifiable:0});
    // The OpenAI Realtime voice key, the KAT key and a same-label GitHub account replaced in place.
    for(const [id,name] of [['voice.openai','OpenAI Realtime'],['call.kat','KAT Cloud'],['platform-cli.github','회사 GitHub']] as const){
      h.rotate(id,name,'x'.repeat(40));
      const s=await h.call('status',{});
      expect(s.body.sources.find((r:any)=>r.id===id)).toMatchObject({changed:1});
      expect(s.body.needsFile).toBe(true);expect(s.body.lastExport.coversAll).toBe(false);
      const again=await h.call('export',{passphrase:PASS},{sign:true});
      await h.call('export-saved',{exportId:again.body.exportId});
      expect((await h.call('status',{})).body.needsFile).toBe(false);
    }
    // A record from before markers (v1: name digests only) cannot say whether a value changed.
    const {writeFileSync}=await import('node:fs');
    const recordFile=join(h.appDataDir,'device-key-backup','last-export.json');
    const v2=JSON.parse(readFileSync(recordFile,'utf8'));
    writeFileSync(recordFile,JSON.stringify({version:1,createdAt:v2.createdAt,names:v2.keys.map((k:any)=>k.n)}));
    const old=await h.call('status',{});
    expect(old.body.unverifiable).toBe(4);expect(old.body.needsFile).toBe(true);
  });

  test('E: a key the store lists but whose keychain value is gone is shown, not carried, and never keeps the file 「needed」',async()=>{
    const h=harness({'ext-ai.tavily':[{name:'업무용 검색',value:TAVILY,meta:{monthlyCap:1000}},{name:'지운 키',value:'gone',missing:true}]});
    const before=await h.call('status',{});
    expect(before.body.sources.find((s:any)=>s.id==='ext-ai.tavily')).toMatchObject({present:true,count:1,missing:1});
    const exported=await h.call('export',{passphrase:PASS},{sign:true});
    expect(exported.body.total).toBe(1);
    await h.call('export-saved',{exportId:exported.body.exportId});
    const after=await h.call('status',{});
    expect(after.body).toMatchObject({needsFile:false,missing:1});
    // 2026-12-12: presence also says how many can be carried, so 반납 점검 shows 「있음 (1개) · 1개는 …」 for a partly missing list.
    expect((await h.host.presence()).sources.find(s=>s.id==='ext-ai.tavily')).toEqual({id:'ext-ai.tavily',present:true,count:1,missing:1});
  });

  test('G: the same requestId sent twice runs once — the second answers 「running」; another request waits; import-status says running',async()=>{
    const old=harness(OLD as never);
    const file=(await old.call('export',{passphrase:PASS},{sign:true})).body.text as string;
    const fresh=harness({});
    const release=fresh.hold();
    const requestId=randomUUID();
    const firstCall=fresh.call('import',{fileText:file,passphrase:PASS,requestId},{sign:true});
    // The slot is taken before the file is even opened: import-status already says 「running」, never 「absent」.
    let seen='';for(let i=0;i<200&&seen!=='running';i++){seen=(await fresh.call('import-status',{requestId})).body.state;if(seen!=='running')await Bun.sleep(5);}
    expect(seen).toBe('running');
    const secondCall=fresh.call('import',{fileText:file,passphrase:PASS,requestId},{sign:true});
    const other=fresh.call('import',{fileText:file,passphrase:PASS,requestId:randomUUID()},{sign:true});
    const [second,otherAnswer]=await Promise.all([secondCall,other]);
    expect(second.status).toBe(200);expect(second.body.state).toBe('running');expect(second.body.replayed).toBe(true);
    expect(otherAnswer.status).toBe(409);expect(otherAnswer.body.code).toBe('KEY_BACKUP_IMPORT_RUNNING');
    expect((await fresh.call('import-status',{requestId})).body.state).toBe('running');
    release();
    const first=await firstCall;
    expect(first.body.state).toBe('done');expect(first.body.replayed).toBe(false);
    expect(fresh.writes).toHaveLength(4);
    expect((await fresh.call('imports',{})).body.imports.map((r:any)=>[r.requestId,r.state])).toEqual([[requestId,'done']]);
    // The reservation is synchronous: before the first await (scrypt) another send of the same request sees it.
    const third=harness({});
    const id=randomUUID(),argsJson=JSON.stringify({fileText:file,passphrase:PASS,requestId:id});
    const signed=()=>{const issuedAt=Date.now(),nonce=randomUUID().replace(/-/g,'');return {op:'import',argsJson,issuedAt,nonce,proof:deviceKeyBackupProof(OWNER_KEY,'import',issuedAt,nonce,argsJson)};};
    const running=third.host.manage(signed());
    const twin=third.host.manage(signed());
    expect(await twin).toMatchObject({state:'running',replayed:true});
    expect(await running).toMatchObject({state:'done',replayed:false});
    expect(third.writes).toHaveLength(4);
  });

  test('a new device: inspect lists names (never values); a clash needs a decision before anything is written',async()=>{
    const old=harness(OLD as never);
    const file=(await old.call('export',{passphrase:PASS,createdSeat:'3호'},{sign:true})).body.text as string;
    const fresh=harness({'voice.openai':[{name:'OpenAI Realtime',value:'sk'+'N'.repeat(40)}],'platform-cli.github':[{name:'회사 GitHub',value:'ghp_'+'N'.repeat(36)}]});
    const wrong=await fresh.call('inspect',{fileText:file,passphrase:'not the passphrase'});
    expect(wrong.status).toBe(400);expect(wrong.body.code).toBe('KEY_BACKUP_UNREADABLE');
    const inspected=await fresh.call('inspect',{fileText:file,passphrase:PASS});
    expect(inspected.status).toBe(200);expect(inspected.body.createdSeat).toBe('3호');
    expect(inspected.body.entries.map((e:any)=>[e.source,e.name,e.exists])).toEqual([
      ['ext-ai.tavily','업무용 검색',false],['voice.openai','OpenAI Realtime',true],['call.kat','KAT Cloud',false],['platform-cli.github','회사 GitHub',true]]);
    expect(inspected.body.entries[1].choices).toEqual(['skip','replace']);
    expect(inspected.body.entries[3].choices).toEqual(['skip','keep-both']);
    // No decision for the two clashes: refused, nothing written.
    const undecided=await fresh.call('import',{fileText:file,passphrase:PASS,requestId:randomUUID()},{sign:true});
    expect(undecided.status).toBe(409);expect(undecided.body.code).toBe('KEY_BACKUP_DECISION_REQUIRED');expect(undecided.body.undecided).toEqual([1,3]);
    expect(fresh.writes).toHaveLength(0);
    // A decision a source cannot take (replace a list item) is refused too.
    expect((await fresh.call('import',{fileText:file,passphrase:PASS,requestId:randomUUID(),decisions:[{index:1,decision:'skip'},{index:3,decision:'replace'}]},{sign:true})).status).toBe(400);
    expect(fresh.writes).toHaveLength(0);
    const requestId=randomUUID();
    const done=await fresh.call('import',{fileText:file,passphrase:PASS,requestId,decisions:[{index:1,decision:'skip'},{index:3,decision:'keep-both'}]},{sign:true});
    expect(done.status).toBe(200);expect(done.body.state).toBe('done');
    expect(done.body.results.map((r:any)=>r.outcome)).toEqual(['written','skipped','written','written']);
    expect(fresh.stores.get('voice.openai')!.map(e=>e.value)).toEqual(['sk'+'N'.repeat(40)]);// kept: the person chose skip
    expect(fresh.stores.get('platform-cli.github')).toHaveLength(2);
    expect(fresh.writes.map(w=>w.mode)).toEqual(['new','new','keep-both']);
    // The same request again answers the record and writes nothing.
    const again=await fresh.call('import',{fileText:file,passphrase:PASS,requestId,decisions:[{index:1,decision:'replace'},{index:3,decision:'keep-both'}]},{sign:true});
    expect(again.body.replayed).toBe(true);expect(fresh.writes).toHaveLength(3);
    for(const text of [...old.responses.slice(1),...fresh.responses])for(const secret of [...SECRETS,PASS,'sk'+'N'.repeat(40)])expect(text.includes(secret)).toBe(false);
  });

  test('an unknown write outcome stops the rest and is never retried by the same request; a definite failure moves on',async()=>{
    const old=harness(OLD as never);
    const file=(await old.call('export',{passphrase:PASS},{sign:true})).body.text as string;
    const fresh=harness({});
    fresh.failNext.set('ext-ai.tavily','failed');fresh.failNext.set('call.kat','unknown');
    const requestId=randomUUID();
    const r=await fresh.call('import',{fileText:file,passphrase:PASS,requestId},{sign:true});
    expect(r.body.results.map((x:any)=>[x.outcome,x.code])).toEqual([['failed','FAKE_FAILED'],['written',null],['unknown','FAKE_UNKNOWN'],['not-run',null]]);
    expect(fresh.writes).toHaveLength(3);
    const status=await fresh.call('import-status',{requestId});
    expect(status.body.results.map((x:any)=>x.outcome)).toEqual(['failed','written','unknown','not-run']);
    const replay=await fresh.call('import',{fileText:file,passphrase:PASS,requestId},{sign:true});
    expect(replay.body.replayed).toBe(true);expect(fresh.writes).toHaveLength(3);
    // A store that throws its own words (which might hold the value) becomes a closed code, never its message.
    const third=harness({});third.failNext.set('ext-ai.tavily','throw');
    const thrown=await third.call('import',{fileText:file,passphrase:PASS,requestId:randomUUID()},{sign:true});
    expect(thrown.body.results[0]).toMatchObject({outcome:'unknown',code:'KEY_BACKUP_WRITE_UNKNOWN'});
    for(const text of third.responses)expect(text.includes(TAVILY)).toBe(false);
    // The records on disk hold names and outcomes, never a value.
    const dir=join(fresh.appDataDir,'device-key-backup','imports');
    for(const f of readdirSync(dir))for(const secret of SECRETS)expect(readFileSync(join(dir,f),'utf8')).not.toContain(secret);
  });

  test('a source that cannot be read stops the export: no file that silently misses keys',async()=>{
    const h=harness(OLD as never);
    h.sources.find(s=>s.id==='call.kat')!.read=async()=>{throw new Error(`keychain locked ${KAT}`);};
    const r=await h.call('export',{passphrase:PASS},{sign:true});
    expect(r.status).toBe(409);expect(r.body.code).toBe('KEY_BACKUP_SOURCE_UNREADABLE');expect(r.body.text).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toContain(KAT);
    const empty=harness({});
    expect((await empty.call('export',{passphrase:PASS},{sign:true})).body.code).toBe('KEY_BACKUP_NOTHING');
    expect((await h.call('export',{passphrase:'short'},{sign:true})).body.code).toBe('KEY_BACKUP_PASSPHRASE_INVALID');
  });
});

describe('실제 저장소 어댑터 (가짜 저장소로)',()=>{
  const present=(modifiedAt:string|null)=>async()=>({state:'present' as const,modifiedAt});
  test('voice: an environment key is not carried; replace writes through the store; the same value is 「already」; the marker is the item date',async()=>{
    let keySource='keychain',stored=VOICE;const configured:string[]=[];
    const source=voiceKeySource(()=>({status:()=>({keySource}),key:async()=>stored,configure:async r=>{configured.push(r.action);stored=r.apiKey;}}),present('2026-12-12T01:00:00Z'));
    expect(await source.inventory()).toEqual([{name:'OpenAI Realtime',marker:'2026-12-12T01:00:00Z'}]);
    expect(await source.write({name:'OpenAI Realtime',value:VOICE},'replace')).toBe('already');
    await expect(source.write({name:'OpenAI Realtime',value:'sk'+'W'.repeat(40)},'new')).rejects.toMatchObject({outcome:'failed'});
    expect(await source.write({name:'OpenAI Realtime',value:'sk'+'W'.repeat(40)},'replace')).toBe('written');
    expect(configured).toEqual(['configure']);
    // Settings say configured but the keychain item is gone: listed as missing (nothing to carry).
    const gone=voiceKeySource(()=>({status:()=>({keySource:'keychain'}),key:async()=>{throw new Error('x');},configure:async()=>{}}),async()=>({state:'absent'}));
    expect(await gone.inventory()).toEqual([{name:'OpenAI Realtime',marker:null,missing:true}]);
    keySource='environment';
    expect(await source.inventory()).toEqual([]);expect(await source.read()).toEqual([]);
  });
  test('I: KAT presence comes from the item attributes — the value is read only for the file itself; never overwrites without 「replace」',async()=>{
    let value:string|null=KAT,gets=0;
    const source=katKeySource({get:async()=>{gets++;return value;},set:async v=>{value=v;},item:present('2026-12-12T02:00:00Z')});
    expect(await source.inventory()).toEqual([{name:'KAT Cloud',marker:'2026-12-12T02:00:00Z'}]);
    expect(gets).toBe(0);
    expect(await katKeySource({get:async()=>{throw new Error('never');},set:async()=>{},item:async()=>({state:'absent'})}).inventory()).toEqual([]);
    // A store that cannot say is 「확인하지 못함」, never 「없음」.
    await expect(katKeySource({get:async()=>null,set:async()=>{},item:async()=>({state:'unknown'})}).inventory()).rejects.toThrow();
    await expect(source.write({name:'KAT Cloud',value:'kat_'+'Z'.repeat(30)},'new')).rejects.toMatchObject({outcome:'failed'});
    expect(value).toBe(KAT);
    expect(await source.write({name:'KAT Cloud',value:'kat_'+'Z'.repeat(30)},'replace')).toBe('written');
    const lossy=katKeySource({get:async()=>null,set:async()=>{},item:async()=>({state:'absent'})});
    await expect(lossy.write({name:'KAT Cloud',value:KAT},'new')).rejects.toMatchObject({outcome:'unknown',code:'KAT_KEY_READBACK'});
  });
  test('E: external AI — a row whose keychain item is gone is 「missing」 in the inventory and skipped by read, so both agree',async()=>{
    const rows=[{keyId:'k-live',label:'업무용',monthlyCap:null,addedAt:'2026-12-01T00:00:00.000Z',phase:'active'},{keyId:'k-gone',label:'지운 키',monthlyCap:null,addedAt:'2026-12-01T00:00:00.000Z',phase:'active'},
      {keyId:'k-pending',label:'대기',monthlyCap:null,addedAt:'2026-12-01T00:00:00.000Z',phase:'pending'}];
    const keyring={listSync:()=>({version:1,revision:'r',keys:rows})} as never;
    const secrets={get:async(_s:string,id:string)=>id==='k-live'?TAVILY:null,set:async()=>{},delete:async()=>{}};
    const source=externalAiKeySource('ext-ai.tavily',keyring,secrets,'svc',async(_s,account)=>account==='k-live'?{state:'present',modifiedAt:null}:{state:'absent'});
    expect(await source.inventory()).toEqual([{name:'업무용',marker:'k-live'},{name:'지운 키',marker:'k-gone',missing:true}]);
    expect((await source.read()).map(e=>[e.name,e.marker])).toEqual([['업무용','k-live']]);
  });
  test('F: the Gemini voice key — inventory from the settings file only, the per-save marker, replace through its own save',async()=>{
    let configured=true,key='AIza'+'G'.repeat(35),marker='iv:one',reads=0;const saved:string[]=[];
    const store={status:()=>({supported:true,configured,model:'gemini-live-x'}),keyMarker:()=>configured?marker:null,
      runtimeKey:async()=>{reads++;return key;},perform:async(r:{apiKey:string;model:string})=>{saved.push(r.model);key=r.apiKey;marker='iv:two';configured=true;}};
    const source=geminiKeySource(()=>store,present(null));
    expect(await source.inventory()).toEqual([{name:'Gemini Live',marker:'iv:one'}]);expect(reads).toBe(0);
    expect(await source.write({name:'Gemini Live',value:key},'replace')).toBe('already');
    await expect(source.write({name:'Gemini Live',value:'AIza'+'H'.repeat(35)},'new')).rejects.toMatchObject({outcome:'failed',code:'KEY_BACKUP_DECISION_REQUIRED'});
    expect(await source.write({name:'Gemini Live',value:'AIza'+'H'.repeat(35)},'replace')).toBe('written');
    expect(saved).toEqual(['gemini-live-x']);expect(await source.inventory()).toEqual([{name:'Gemini Live',marker:'iv:two'}]);
    await expect(source.write({name:'Gemini Live',value:key},'keep-both')).rejects.toMatchObject({code:'KEY_BACKUP_DECISION_INVALID'});
    configured=false;expect(await source.inventory()).toEqual([]);
  });
  test('verifier blocker: a voice or Gemini key the inventory calls missing is skipped by read, so the file is still made',async()=>{
    // Settings say the OpenAI key is in the keychain, but the item is gone (a reset keychain, a moved device).
    let keyCalls=0;
    const voiceGone=voiceKeySource(()=>({status:()=>({keySource:'keychain'}),key:async()=>{keyCalls++;throw new Error('no item');},configure:async()=>{}}),async()=>({state:'absent'}));
    expect(await voiceGone.inventory()).toEqual([{name:'OpenAI Realtime',marker:null,missing:true}]);
    expect(await voiceGone.read()).toEqual([]);expect(keyCalls).toBe(0);
    // Gemini settings saved, but the AES key that opens them is gone from the keychain: missing, and read skips it.
    const asked:string[]=[];
    const geminiStore={status:()=>({supported:true,configured:true,model:'m'}),keyMarker:()=>'iv:x',runtimeKey:async()=>{throw new Error('no aes key');},perform:async()=>{}};
    const geminiGone=geminiKeySource(()=>geminiStore,async(service,account)=>{asked.push(`${service}/${account}`);return {state:'absent'};});
    expect(await geminiGone.inventory()).toEqual([{name:'Gemini Live',marker:'iv:x',missing:true}]);
    expect(await geminiGone.read()).toEqual([]);
    expect(asked[0]).toBe(`${GEMINI_VOICE_AES_KEYCHAIN.service}/${GEMINI_VOICE_AES_KEYCHAIN.account}`);
    // Through the host: both missing rows are shown, never counted, and export still makes a file with the other keys.
    const appDataDir=tempRoot();
    const tavily:DeviceKeyBackupSource={id:'ext-ai.tavily',inventory:async()=>[{name:'업무용',marker:'k1'}],read:async()=>[{name:'업무용',value:TAVILY,marker:'k1'}],write:async()=>'written'};
    const host=createDeviceKeyBackupHost({appDataDir,sources:[tavily,voiceGone,geminiGone],verifier:new DeviceKeyBackupProofVerifier(OWNER_KEY),platform:'darwin',kdf:{...FAST}});
    const status=await host.status();
    expect(status.missing).toBe(2);
    const argsJson=JSON.stringify({passphrase:PASS}),issuedAt=Date.now(),nonce=randomUUID().replace(/-/g,'');
    const exported=await host.manage({op:'export',argsJson,issuedAt,nonce,proof:deviceKeyBackupProof(OWNER_KEY,'export',issuedAt,nonce,argsJson)}) as {total:number;exportId:string;createdAt:string};
    expect(exported.total).toBe(1);
    // The answer carries the time export-saved records, so a screen whose confirm answer was lost can compare.
    const saved=await host.manage({op:'export-saved',argsJson:JSON.stringify({exportId:exported.exportId})}) as {createdAt:string};
    expect(saved.createdAt).toBe(exported.createdAt);
    expect((await host.status()).lastExport?.createdAt).toBe(exported.createdAt);
    expect((await host.status()).needsFile).toBe(false);
    // Gemini off macOS (DPAPI: attributes 「unknown」): listed as before, not missing.
    expect(await geminiKeySource(()=>geminiStore,async()=>({state:'unknown'})).inventory()).toEqual([{name:'Gemini Live',marker:'iv:x'}]);
  });
  test('verifier: the voice and KAT markers are read before the value — a save in between shows 「바뀜」, never a stale ✅',async()=>{
    const order:string[]=[];
    const voice=voiceKeySource(()=>({status:()=>({keySource:'keychain'}),key:async()=>{order.push('value');return VOICE;},configure:async()=>{}}),
      async()=>{order.push('marker');return {state:'present',modifiedAt:'2026-12-12T01:00:00Z'};});
    await voice.read();
    expect(order).toEqual(['marker','value']);
    order.length=0;
    const kat=katKeySource({get:async()=>{order.push('value');return KAT;},set:async()=>{},item:async()=>{order.push('marker');return {state:'present',modifiedAt:null};}});
    await kat.read();
    expect(order).toEqual(['marker','value']);
  });
  test('verifier: off macOS the KAT presence comes from the store itself — no KAT is 「없음」, not 「확인하지 못함」',async()=>{
    let value:string|null=null,gets=0;
    const api={get:async()=>{gets++;return value;},set:async(o:{value:string})=>{value=o.value;}};
    const unknown=async()=>({state:'unknown' as const});
    const windows=bunSingleSecret({service:'svc',name:'kat'},unknown,{platform:'win32',api});
    expect(await windows.item()).toEqual({state:'absent'});
    expect(await katKeySource(windows).inventory()).toEqual([]);
    value=KAT;
    expect(await windows.item()).toEqual({state:'present',modifiedAt:null});
    expect(await katKeySource(windows).inventory()).toEqual([{name:'KAT Cloud',marker:null}]);
    // A store that throws stays 「확인하지 못함」.
    const broken=bunSingleSecret({service:'svc',name:'kat'},unknown,{platform:'win32',api:{get:async()=>{throw new Error('x');},set:async()=>{}}});
    expect(await broken.item()).toEqual({state:'unknown'});
    // On macOS an unknown attribute read never falls back to reading the value.
    gets=0;
    const mac=bunSingleSecret({service:'svc',name:'kat'},unknown,{platform:'darwin',api});
    expect(await mac.item()).toEqual({state:'unknown'});expect(gets).toBe(0);
    // Through the host on Windows: no KAT and nothing else → nothing to move, no file asked for.
    const host=createDeviceKeyBackupHost({appDataDir:tempRoot(),sources:[katKeySource(bunSingleSecret({service:'svc',name:'kat'},unknown,{platform:'win32',api:{get:async()=>null,set:async()=>{}}}))],
      verifier:new DeviceKeyBackupProofVerifier(null),platform:'win32',kdf:{...FAST}});
    const presence=await host.presence();
    expect(presence.sources.find(s=>s.id==='call.kat')).toMatchObject({present:false});
    expect(presence.needsFile).toBe(false);expect(presence.ownerConfirm).toBe('mac-only');
  });
  test('F: a file with the Gemini key is payload v2; a v1 file is still read; a v1 file naming a newer source is refused',async()=>{
    const gemini:DeviceKeyBackupEntry={source:'voice.gemini',name:'Gemini Live',value:'AIza'+'G'.repeat(35)};
    const v2=await encryptDeviceKeyBackup({entries:[...entries,gemini],passphrase:PASS,createdSeat:null,now:new Date(),kdf:FAST});
    const opened=await decryptDeviceKeyBackup(v2,PASS);
    expect(opened.payload.payloadVersion).toBe(2);expect(opened.payload.credentials.at(-1)).toEqual(gemini);
    const v1=await decryptDeviceKeyBackup(await encryptDeviceKeyBackup({entries,passphrase:PASS,createdSeat:null,now:new Date(),kdf:FAST}),PASS);
    expect(v1.payload.payloadVersion).toBe(1);
    // Hand-made: payloadVersion 1 with a v2-only source inside.
    const header:DeviceKeyBackupHeader={format:'agentstoz-device-key-backup',version:1,kdf:{...FAST},salt:Buffer.alloc(16,3).toString('base64'),
      cipher:'aes-256-gcm',nonce:Buffer.alloc(12,4).toString('base64'),createdSeat:null,createdAt:new Date().toISOString()};
    const k=scryptSync(PASS,Buffer.from(header.salt,'base64'),32,{N:FAST.N,r:8,p:1});
    const c=createCipheriv('aes-256-gcm',k,Buffer.from(header.nonce,'base64'));c.setAAD(deviceKeyBackupAad(header));
    const ct=Buffer.concat([c.update(JSON.stringify({payloadVersion:1,credentials:[gemini],browserLogins:{sectionVersion:0,status:'reserved',entries:[]}})),c.final()]);
    await expect(decryptDeviceKeyBackup(JSON.stringify({...header,ciphertext:ct.toString('base64'),tag:c.getAuthTag().toString('base64')}),PASS)).rejects.toMatchObject({code:'KEY_BACKUP_PAYLOAD_INVALID'});
  });
  test('keychain attributes: never -g or -w, absent is exit 44, only the modification date is kept',async()=>{
    const calls:string[][]=[];
    const out='keychain: "/x/login.keychain-db"\nattributes:\n    "acct"<blob>="api-key"\n    "mdat"<timedate>=0x32303236313231323032303330395A00  "20261212020309Z\\000"\n    "svce"<blob>="svc"\n';
    expect(await keychainItemState('svc','api-key',{platform:'darwin',run:async a=>{calls.push(a);return {code:0,text:out};}})).toEqual({state:'present',modifiedAt:'2026-12-12T02:03:09Z'});
    expect(calls[0]).toEqual(['find-generic-password','-s','svc','-a','api-key']);
    expect(calls.flat().some(a=>a==='-g'||a==='-w')).toBe(false);
    expect(await keychainItemState('svc','a',{platform:'darwin',run:async()=>({code:44,text:''})})).toEqual({state:'absent'});
    expect(await keychainItemState('svc','a',{platform:'darwin',run:async()=>({code:1,text:''})})).toEqual({state:'unknown'});
    expect(await keychainItemState('svc','a',{platform:'win32',run:async()=>{throw new Error('not called');}})).toEqual({state:'unknown'});
    expect(keychainModificationDate('no date here')).toBeNull();
  });
});
