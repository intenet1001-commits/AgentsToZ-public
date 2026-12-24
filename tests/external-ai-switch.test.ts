import {afterEach,expect,test} from 'bun:test';
import {chmodSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EXTERNAL_AI_SERVICES} from '../src/external-ai/protocol';
import {ensureServiceDir,externalAiServiceDir} from '../src/external-ai/fsPrivate';
import {BASE_SWITCH_SCHEMA,ExternalAiAbortRegistry,ExternalAiSwitch} from '../src/external-ai/switchStore';

// Round 1 of 외부 AI 서비스 스위치 (2026-12-08): off by default, paused after every restart, OFF always works.
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function appData(){const d=mkdtempSync(join(tmpdir(),'ext-ai-switch-'));dirs.push(d);return d;}
const tavily=EXTERNAL_AI_SERVICES.tavily;
function sw(dir:string,extra:Partial<ConstructorParameters<typeof ExternalAiSwitch>[0]>={}){
  return new ExternalAiSwitch({appDataDir:dir,spec:tavily,schema:BASE_SWITCH_SCHEMA,now:()=>Date.UTC(2026,11,8),...extra});
}
function plant(dir:string,content:string){
  const sd=ensureServiceDir(dir,'tavily');const f=join(sd,'switch.json');writeFileSync(f,content,{mode:0o600});chmodSync(f,0o600);return f;
}
const valid={version:1,mode:'on',consentVersion:1,updatedAt:'2026-12-08T00:00:00.000Z'};

test('a missing file reads off; every malformed file reads unreadable, never on',()=>{
  const dir=appData();
  expect(sw(dir).read()).toEqual({status:'missing',file:null});
  for(const bad of [
    JSON.stringify({...valid,extra:1}),
    JSON.stringify({version:1,mode:'on',consentVersion:1}),
    JSON.stringify({...valid,version:2}),
    JSON.stringify({...valid,mode:'ON'}),
    JSON.stringify({...valid,consentVersion:'1'}),
    '{not json',
    JSON.stringify({...valid,parts:{effort:true}}), // Jev's key in a Tavily file (per-service schema, 13-9)
    JSON.stringify({...valid,updatedAt:'x'.repeat(5000)}), // over 4096 bytes
  ]){
    plant(dir,bad);
    expect(sw(dir).read().status).toBe('unreadable');
  }
  plant(dir,JSON.stringify(valid));
  expect(sw(dir).read()).toEqual({status:'ok',file:valid as any});
});

test('a symlinked switch file or service directory is unreadable and is never written through',()=>{
  const dir=appData();const sd=ensureServiceDir(dir,'tavily');
  const target=join(dir,'elsewhere.json');writeFileSync(target,JSON.stringify(valid),{mode:0o600});
  symlinkSync(target,join(sd,'switch.json'));
  expect(sw(dir).read().status).toBe('unreadable');
  const dir2=appData();const real=join(dir2,'real');mkdirSync(real,{mode:0o700});
  symlinkSync(real,join(dir2,'external-ai'));
  expect(()=>ensureServiceDir(dir2,'tavily')).toThrow();
  expect(sw(dir2).read().status).toBe('unreadable');
  const s=sw(dir2);expect(()=>s.turnOn(1)).toThrow();expect(s.armed()).toBe(false);
  expect(existsSync(join(real,'tavily','switch.json'))).toBe(false);
});

test('a group- or world-readable service directory is refused',()=>{
  const dir=appData();const sd=ensureServiceDir(dir,'tavily');chmodSync(sd,0o755);
  expect(()=>ensureServiceDir(dir,'tavily')).toThrow();
  expect(sw(dir).read().status).toBe('unreadable');
});

test('writes are 0600 atomic files in 0700 directories',async()=>{
  const dir=appData();const s=sw(dir);
  await s.turnOn(1);
  const f=join(externalAiServiceDir(dir,'tavily'),'switch.json');
  expect(statSync(f).mode&0o777).toBe(0o600);
  expect(statSync(join(dir,'external-ai')).mode&0o777).toBe(0o700);
  expect(statSync(externalAiServiceDir(dir,'tavily')).mode&0o777).toBe(0o700);
  expect(lstatSync(f).isFile()).toBe(true);
  expect(JSON.parse(readFileSync(f,'utf8'))).toEqual({version:1,mode:'on',consentVersion:1,updatedAt:'2026-12-08T00:00:00.000Z'});
});

test('turning on arms in memory; a new switch on the same folder (a restart) is not armed',async()=>{
  const dir=appData();const s=sw(dir);
  expect(s.armed()).toBe(false);
  await s.turnOn(1);
  expect(s.armed()).toBe(true);
  const restarted=sw(dir);
  expect(restarted.read().status).toBe('ok');
  expect(restarted.armed()).toBe(false);
  restarted.arm();
  expect(restarted.armed()).toBe(true);
});

test('OFF disarms and aborts before it writes, bumps the epoch, and falls back written → removed → memory',async()=>{
  const dir=appData();
  const order:string[]=[];
  const s=sw(dir,{io:{
    write:(d,p,c)=>{order.push(`write armed=${s.armed()} aborted=${signal.aborted}`);throw Error('disk full');},
    unlink:()=>{order.push('unlink');throw Error('EPERM');},
  }});
  await sw(dir).turnOn(1);s.arm();
  const signal=s.aborts.signal();
  const epoch=s.epoch();
  expect(s.off('card')).toEqual({persisted:'memory'});
  expect(order).toEqual(['write armed=false aborted=true','unlink']);
  expect(s.armed()).toBe(false);
  expect(s.epoch()).toBe(epoch+1);

  const removed=sw(dir,{io:{write:()=>{throw Error('disk full');}}});removed.arm();
  expect(removed.off('mcp')).toEqual({persisted:'removed'});
  expect(removed.read().status).toBe('missing');

  const ok=sw(dir);await ok.turnOn(1);
  expect(ok.off('workroom-menu')).toEqual({persisted:'written'});
  expect(ok.read()).toMatchObject({status:'ok',file:{mode:'off',consentVersion:1}});
});

test('OFF works even when the file is unreadable, and keeps working with no file at all',()=>{
  const dir=appData();plant(dir,'{broken');
  const s=sw(dir);
  expect(s.off('card').persisted).toBe('written');
  expect(s.read()).toMatchObject({status:'ok',file:{mode:'off'}});
  const empty=sw(appData());
  expect(empty.off('card').persisted).toBe('written');
});

test('acknowledge records the consent version and keeps the mode',async()=>{
  const dir=appData();const s=sw(dir);
  await s.acknowledge(1);
  expect(s.read()).toMatchObject({status:'ok',file:{mode:'off',consentVersion:1}});
  expect(s.armed()).toBe(false);
});

test('the abort registry aborts by tag or all, and forgets released signals',()=>{
  const r=new ExternalAiAbortRegistry();
  const a=r.signal('effort'),b=r.signal(),c=r.signal('effort');
  r.release(c);
  r.abortTag('effort');
  expect(a.aborted).toBe(true);expect(b.aborted).toBe(false);expect(c.aborted).toBe(false);
  r.abortAll();
  expect(b.aborted).toBe(true);
  expect(r.size()).toBe(0);
});

// ── The runtime's state precedence, restarts and no-cache reads (R1-§2) ──
import {createExternalAiRuntime} from '../src/external-ai/runtime';
import {ExternalAiOwnerProofVerifier} from '../src/external-ai/ownerProof';
import type {ExternalAiSecrets} from '../src/external-ai/keyring';
import type {ExternalAiServiceSpec} from '../src/external-ai/protocol';

const FAKE_KEY='tvly-FAKE-TEST-KEY-000000000000000000';
function memorySecrets():ExternalAiSecrets{
  const store=new Map<string,string>();
  return {async get(s,k){return store.get(`${s}|${k}`)??null;},async set(s,k,v){store.set(`${s}|${k}`,v);},async delete(s,k){store.delete(`${s}|${k}`);}};
}
function testSpecs(perDay=2):Record<'jev'|'tavily',ExternalAiServiceSpec>{
  return {jev:EXTERNAL_AI_SERVICES.jev,tavily:{...EXTERNAL_AI_SERVICES.tavily,available:true,limits:{...EXTERNAL_AI_SERVICES.tavily.limits,perDay}}};
}
function runtime(dir:string,o:{platform?:string;env?:Record<string,string|undefined>;secrets?:ExternalAiSecrets;real?:boolean;now?:()=>number}={}){
  return createExternalAiRuntime({appDataDir:dir,platform:o.platform??'darwin',secrets:o.secrets??memorySecrets(),
    verifier:new ExternalAiOwnerProofVerifier(null),specs:o.real?undefined:testSpecs(),env:o.env??{},timeZone:'UTC',
    now:o.now??(()=>Date.UTC(2026,11,8,3))});
}

test('state follows the fixed precedence list, one case per state, and only on is effective',async()=>{
  const dir=appData();const secrets=memorySecrets();const env:Record<string,string|undefined>={};
  expect(runtime(dir,{platform:'linux'}).state('tavily')).toBe('unsupported-host');
  expect(runtime(dir,{real:true}).state('tavily')).toBe('off');
  expect(runtime(dir,{real:true}).state('jev')).toBe('off');
  const rt=runtime(dir,{secrets,env});
  expect(rt.state('tavily')).toBe('off');
  plant(dir,'{not json');
  expect(rt.state('tavily')).toBe('unreadable');
  plant(dir,JSON.stringify({...valid,mode:'off'}));
  expect(rt.state('tavily')).toBe('off');
  rt.switches.tavily.turnOn(0);
  expect(rt.state('tavily')).toBe('needs-consent');
  rt.switches.tavily.turnOn(1);
  expect(rt.state('tavily')).toBe('no-key');
  const {keyId}=await rt.keyrings.tavily.add({key:FAKE_KEY,label:'개인',expectedRevision:rt.keyrings.tavily.listSync().revision});
  rt.hold.set('error');
  expect(rt.state('tavily')).toBe('key-unavailable');
  rt.hold.clear('check');
  await rt.usage.tavily.markKey(keyId,'rejected');
  expect(rt.state('tavily')).toBe('key-rejected');
  await rt.usage.tavily.markKey(keyId,'exhausted',Date.UTC(2027,0,1));
  expect(rt.state('tavily')).toBe('all-keys-exhausted');
  await rt.usage.tavily.markKey(keyId,'ready');
  env.HTTPS_PROXY='http://127.0.0.1:9';
  expect(rt.state('tavily')).toBe('network-override');
  delete env.HTTPS_PROXY;
  expect(rt.state('tavily')).toBe('on');
  expect(rt.effective('tavily')).toBe(true);
  // A restart: the file still says on, a new runtime is not armed.
  const restarted=runtime(dir,{secrets});
  expect(restarted.state('tavily')).toBe('paused-after-restart');
  expect(restarted.effective('tavily')).toBe(false);
  const view=(await restarted.view('tavily')).services[0]!;
  expect([view.mode,view.armed]).toEqual(['on',false]);   // 「다시 켜기」 is offered from mode on + not armed
  restarted.switches.tavily.arm();
  expect(restarted.state('tavily')).toBe('on');
  for(let i=0;i<2;i++)await restarted.usage.tavily.record({keyId,cost:1,sent:true,source:'mcp'});
  expect(restarted.state('tavily')).toBe('cap');
  expect(restarted.effective('tavily')).toBe(false);
  expect((await restarted.view('tavily')).services[0]!.armed).toBe(true);
  const states=new Set(['unsupported-host','not-ready','unreadable','off','needs-consent','no-key','key-unavailable','key-rejected',
    'all-keys-exhausted','network-override','cap','paused-after-restart','on']);
  expect(states.size).toBe(13);
});

test('effective() re-reads the switch file on every call',async()=>{
  const dir=appData();const rt=runtime(dir);
  rt.switches.tavily.turnOn(1);
  const {keyId}=await rt.keyrings.tavily.add({key:FAKE_KEY,label:'개인',expectedRevision:rt.keyrings.tavily.listSync().revision});
  await rt.usage.tavily.markKey(keyId,'ready');
  expect(rt.effective('tavily')).toBe(true);
  plant(dir,JSON.stringify({...valid,mode:'off'}));
  expect(rt.effective('tavily')).toBe(false);
  plant(dir,JSON.stringify(valid));
  expect(rt.effective('tavily')).toBe(true);
});

// ── 2026-12-08 review: a ledger read failure fails closed; the daily cap survives a restart across a westward time zone ──
test('a usage ledger that cannot be read keeps an exhausted service off and is never renamed or wiped',async()=>{
  const dir=appData();const rt=runtime(dir);
  rt.switches.tavily.turnOn(1);
  const {keyId}=await rt.keyrings.tavily.add({key:FAKE_KEY,label:'개인',expectedRevision:rt.keyrings.tavily.listSync().revision});
  await rt.usage.tavily.markKey(keyId,'ready');
  expect(rt.state('tavily')).toBe('on');
  await rt.usage.tavily.markKey(keyId,'exhausted',Date.UTC(2027,0,1));
  expect(rt.state('tavily')).toBe('all-keys-exhausted');
  const f=join(externalAiServiceDir(dir,'tavily'),'usage.json');
  chmodSync(f,0o644);   // e.g. restored from a backup: the strict reader refuses it
  for(let i=0;i<3;i++){
    expect(rt.state('tavily')).toBe('unreadable');
    expect(rt.begin('tavily').ok).toBe(false);
  }
  expect(existsSync(f)).toBe(true);
  expect(existsSync(f+'.damaged')).toBe(false);
  // A write never overwrites a ledger it could not read.
  await expect(rt.usage.tavily.record({keyId,cost:1,sent:true,source:'mcp'})).rejects.toThrow();
  chmodSync(f,0o600);
  expect(rt.state('tavily')).toBe('all-keys-exhausted');
  expect(rt.usage.tavily.keyState(keyId)?.state).toBe('exhausted');
});

test('the daily cap holds after a restart under a time zone that moves the local day backwards',async()=>{
  const dir=appData();const secrets=memorySecrets();
  let tz='Asia/Seoul';
  const now=()=>Date.parse('2026-12-08T01:00:00Z');   // 12-08 in Seoul, 12-07 in Los Angeles
  const make=()=>createExternalAiRuntime({appDataDir:dir,platform:'darwin',secrets,verifier:new ExternalAiOwnerProofVerifier(null),
    specs:testSpecs(2),env:{},timeZone:()=>tz,now});
  const seoul=make();
  seoul.switches.tavily.turnOn(1);
  const {keyId}=await seoul.keyrings.tavily.add({key:FAKE_KEY,label:'개인',expectedRevision:seoul.keyrings.tavily.listSync().revision});
  await seoul.usage.tavily.markKey(keyId,'ready');
  for(let i=0;i<2;i++){
    const r=seoul.begin('tavily');expect(r.ok).toBe(true);
    if(r.ok){r.ticket.settle(true);await seoul.usage.tavily.record({keyId,cost:1,sent:true,source:'mcp'});}
  }
  expect(seoul.state('tavily')).toBe('cap');
  tz='America/Los_Angeles';
  const la=make();
  la.switches.tavily.arm();
  expect(la.serviceView('tavily').today.calls).toBe(2);
  expect(la.state('tavily')).toBe('cap');
  expect(la.begin('tavily')).toEqual({ok:false,code:'EXT_AI_CAP'});
});
