import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {externalAiSend} from '../src/external-ai/egress';
import {reviewRouting,routingEnable} from '../src/externalAiRoutingReview';
import {externalAiServiceDir} from '../src/external-ai/fsPrivate';
import type {ExternalAiSecrets} from '../src/external-ai/keyring';
import {createJevConnectionAdapter} from '../src/external-ai/jevConnection';
import {handleExternalAiOwnerRequest,handleExternalAiRequest} from '../src/external-ai/management';
import {ExternalAiOwnerProofVerifier,externalAiPeerProof,externalAiProof} from '../src/external-ai/ownerProof';
import {EXTERNAL_AI_SERVICES,type ExternalAiServiceSpec,type ExternalAiServiceView} from '../src/external-ai/protocol';
import {createExternalAiRuntime,type ExternalAiServiceAdapter} from '../src/external-ai/runtime';

// The two Mac-app routes of 외부 AI 서비스 스위치 R1: view/OFF without proof, everything else behind Main's proof (13-1, 비평 2).
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function appData(){const d=mkdtempSync(join(tmpdir(),'ext-ai-mgmt-'));dirs.push(d);return d;}
// A fake key with no long digit run, so a slice cannot collide with an empty revision (0000000000000000).
const FAKE_KEY='tvly-FAKE-TEST-KEY-q7Wm3Zp9Lx2Rk5Nv8Ty4';
const OWNER_KEY=Buffer.alloc(32,9);
let clock=Date.UTC(2026,11,8,3);
let nonceCounter=0;

function memorySecrets(){
  const store=new Map<string,string>();
  const secrets:ExternalAiSecrets={async get(s,k){return store.get(`${s}|${k}`)??null;},async set(s,k,v){store.set(`${s}|${k}`,v);},async delete(s,k){store.delete(`${s}|${k}`);}};
  return {store,secrets};
}
function testSpecs(o:{perDay?:number}={}):Record<'jev'|'tavily',ExternalAiServiceSpec>{
  return {jev:EXTERNAL_AI_SERVICES.jev,tavily:{...EXTERNAL_AI_SERVICES.tavily,available:true,limits:{...EXTERNAL_AI_SERVICES.tavily.limits,perDay:o.perDay??100}}};
}
function runtime(dir:string,o:{real?:boolean;secrets?:ExternalAiSecrets;adapter?:ExternalAiServiceAdapter|null;key?:Buffer|null;perDay?:number}={}){
  const adapter=o.adapter===undefined?{async checkKey(){return 'ready' as const;}}:o.adapter;
  return createExternalAiRuntime({appDataDir:dir,platform:'darwin',secrets:o.secrets??memorySecrets().secrets,
    verifier:new ExternalAiOwnerProofVerifier(o.key===undefined?OWNER_KEY:o.key,()=>clock),
    adapters:adapter?{tavily:adapter}:{},specs:o.real?undefined:testSpecs({perDay:o.perDay}),env:{},timeZone:'UTC',now:()=>clock});
}
function signed(service:string,op:string,args:unknown,label:'ext-ai-v1'|'ext-ai-ui-v1'=['check','cleanup'].includes(op)?'ext-ai-ui-v1':'ext-ai-v1',key=OWNER_KEY){
  const argsJson=JSON.stringify(args);const nonce=(++nonceCounter).toString(16).padStart(32,'0');
  return {service,ownerOperation:op,argsJson,issuedAt:clock,nonce,label,proof:externalAiProof(key,label,service,op,clock,nonce,argsJson)};
}
async function refused(p:Promise<unknown>){
  try{await p;}catch(error){const e=error as {code:string;status:number;message:string};return {code:e.code,status:e.status,message:e.message};}
  throw Error('accepted');
}
type Rt=ReturnType<typeof runtime>;
const owner=(rt:Rt,op:string,args:unknown,label?:'ext-ai-v1'|'ext-ai-ui-v1')=>handleExternalAiOwnerRequest(signed('tavily',op,args,label),rt) as Promise<{view:ExternalAiServiceView;keyId?:string}>;
const revision=(rt:Rt)=>rt.keyrings.tavily.listSync().revision;
async function readyKey(rt:Rt){
  const {keyId}=await owner(rt,'add-key',{key:FAKE_KEY,label:'개인',expectedRevision:revision(rt)});
  clock+=61_000;
  await owner(rt,'check',{keyId});
  return keyId!;
}
async function turnedOn(rt:Rt){
  const keyId=await readyKey(rt);
  await owner(rt,'on',{consentVersion:1,expectedRevision:revision(rt),expectedEpoch:rt.switches.tavily.epoch()});
  return keyId;
}

test('13-1: the capability alone never turns a service on, but OFF needs no proof',async()=>{
  const dir=appData();const rt=runtime(dir);
  for(const op of ['on','arm','add-key','check','cleanup'])
    expect(await refused(handleExternalAiRequest({service:'tavily',operation:op},rt))).toMatchObject({code:'EXT_AI_OWNER_REQUIRED',status:403});
  const {proof:_drop,...noProof}=signed('tavily','on',{consentVersion:1,expectedRevision:revision(rt),expectedEpoch:0});
  expect(await refused(handleExternalAiOwnerRequest(noProof,rt))).toMatchObject({status:403});
  expect(await refused(handleExternalAiOwnerRequest(signed('tavily','on',{consentVersion:1,expectedRevision:revision(rt),expectedEpoch:0},'ext-ai-v1',Buffer.alloc(32,1)),rt)))
    .toMatchObject({code:'EXT_AI_OWNER_REQUIRED',status:403});
  expect(rt.state('tavily')).toBe('off');
  const off=await handleExternalAiRequest({service:'tavily',operation:'off',source:'card'},rt) as ExternalAiServiceView&{persisted:string};
  expect([off.persisted,off.mode,off.state,off.epoch]).toEqual(['written','off','off',1]);
  expect(rt.audit.events(10).map(e=>[e.event,e.source,e.persisted])).toEqual([['off','card','written']]);
  // A keyless verifier (dev server, Windows, unverified Main) refuses every proof with the installed-app line.
  const keyless=runtime(appData(),{key:null});
  expect(await refused(handleExternalAiOwnerRequest(signed('tavily','on',{consentVersion:1,expectedRevision:'0000000000000000',expectedEpoch:0}),keyless)))
    .toMatchObject({code:'EXT_AI_OWNER_UNAVAILABLE',status:403});
  expect((await keyless.view()).services.every(s=>s.ownerProof==='unavailable')).toBe(true);
});

test('closed bodies: unknown keys, sources and operations are 409; view never cleans up',async()=>{
  const rt=runtime(appData());
  for(const body of [null,[],'x',{service:'openai',operation:'view'},{service:'tavily',operation:'view',cleanup:true},
    {service:'tavily',operation:'off'},{service:'tavily',operation:'off',source:'phone'},{service:'tavily',operation:'off',source:'mcp'},
    {service:'tavily',operation:'off',source:'card',extra:1},{service:'tavily',operation:'delete'},{service:'tavily'}])
    expect(await refused(handleExternalAiRequest(body,rt))).toMatchObject({code:'EXT_AI_REQUEST_INVALID',status:409});
  expect((await handleExternalAiRequest({},rt) as {version:number;services:unknown[]}).services.length).toBe(2);
  expect((await handleExternalAiRequest({service:'jev',operation:'view'},rt) as {services:ExternalAiServiceView[]}).services.map(s=>s.service)).toEqual(['jev']);
  for(const [op,args] of [['on',{consentVersion:1,expectedRevision:revision(rt),expectedEpoch:0,force:true}],['arm',{}],['cleanup',{all:true}],
    ['add-key',{key:FAKE_KEY,label:'개인',expectedRevision:revision(rt),note:'x'}],['acknowledge',{consentVersion:'1'}],['check',{keyId:'xk_bad'}]] as const)
    expect(await refused(owner(rt,op,args))).toMatchObject({code:'EXT_AI_REQUEST_INVALID',status:409});
});

test('Main\'s peer challenge is answered only with the owner key, on the owner route, and is never a proof',async()=>{
  const vector=readFileSync(join(import.meta.dir,'fixtures','external-ai-peer-proof.txt'),'utf8').trim();
  const challenge='00ff'.repeat(16);
  expect(externalAiPeerProof(Buffer.alloc(32,7),challenge)).toBe(vector);   // the same bytes as external_ai_owner.rs
  const rt=runtime(appData());
  expect(await handleExternalAiOwnerRequest({peerChallenge:challenge},rt)).toEqual({peerProof:externalAiPeerProof(OWNER_KEY,challenge)});
  // A server without the key cannot answer: Main then never sends the owner body (2026-12-08 review).
  expect(await refused(handleExternalAiOwnerRequest({peerChallenge:challenge},runtime(appData(),{key:null}))))
    .toMatchObject({code:'EXT_AI_OWNER_UNAVAILABLE',status:403});
  for(const body of [{peerChallenge:'00ff'},{peerChallenge:challenge.toUpperCase()},{peerChallenge:1},{peerChallenge:challenge,service:'tavily'}])
    expect(await refused(handleExternalAiOwnerRequest(body,rt))).toMatchObject({code:'EXT_AI_OWNER_REQUIRED',status:403});
  // The plain route never answers one, and the answer cannot stand in for an owner proof.
  expect(await refused(handleExternalAiRequest({peerChallenge:challenge},rt))).toMatchObject({code:'EXT_AI_REQUEST_INVALID'});
  const answer=externalAiPeerProof(OWNER_KEY,challenge);
  expect(answer).not.toBe(externalAiProof(OWNER_KEY,'ext-ai-v1','tavily','on',clock,'0'.repeat(32),'{}'));
  expect(rt.state('tavily')).toBe('off');
});

test('the plain bodies the Rust proxy passes are exactly the ones the sidecar answers (shared fixture)',async()=>{
  const shared=JSON.parse(readFileSync(join(import.meta.dir,'fixtures','external-ai-plain-bodies.json'),'utf8')) as {allowed:unknown[];refused:unknown[]};
  for(const body of shared.allowed){
    const rt=runtime(appData());
    const answer=await handleExternalAiRequest(body,rt) as {services?:ExternalAiServiceView[]}&Partial<ExternalAiServiceView>;
    expect(answer.services?.length??(answer.service?1:0)).toBeGreaterThan(0);
  }
  expect((await handleExternalAiRequest({},runtime(appData())) as {services:unknown[]}).services.length).toBe(2);
  for(const body of shared.refused)expect(await refused(handleExternalAiRequest(body,runtime(appData())))).toMatchObject({code:expect.stringMatching(/^EXT_AI_(REQUEST_INVALID|OWNER_REQUIRED)$/)});
});

test('an unavailable service refuses every mutating operation',async()=>{
  const rt=createExternalAiRuntime({appDataDir:appData(),platform:'darwin',secrets:memorySecrets().secrets,
    verifier:new ExternalAiOwnerProofVerifier(OWNER_KEY,()=>clock),
    specs:{jev:{...EXTERNAL_AI_SERVICES.jev,available:false},tavily:{...EXTERNAL_AI_SERVICES.tavily,available:false}},
    env:{},now:()=>clock});
  for(const service of ['tavily','jev'] as const){
    for(const [op,args] of [['on',{consentVersion:1,expectedRevision:'0000000000000000',expectedEpoch:0}],['arm',{expectedEpoch:0}],
      ['add-key',{key:FAKE_KEY,label:'개인',expectedRevision:'0000000000000000'}],['remove-key',{keyId:'xk_0011223344556677',expectedRevision:'0000000000000000'}],
      ['reorder',{keyIds:[],expectedRevision:'0000000000000000'}],['set-key',{keyId:'xk_0011223344556677',label:'x',expectedRevision:'0000000000000000'}],
      ['acknowledge',{consentVersion:1}],['check',{keyId:'xk_0011223344556677'}]] as const)
      expect(await refused(handleExternalAiOwnerRequest(signed(service,op,args),rt))).toMatchObject({code:'EXT_AI_NOT_READY',status:409});
  }
  const view=await handleExternalAiRequest({},rt) as {services:ExternalAiServiceView[]};
  expect(view.services.map(s=>[s.service,s.state,s.available,s.mode,s.armed])).toEqual([['jev','not-ready',false,null,false],['tavily','not-ready',false,null,false]]);
  // Cleanup is local and still works.
  expect((await owner(rt,'cleanup',{})).view.state).toBe('not-ready');
  expect(rt.begin('tavily')).toEqual({ok:false,code:'EXT_AI_NOT_READY'});
});

test('Jev review suppresses an already active service and requires a fresh owner action after restart',async()=>{
  const dir=appData();
  const secrets=memorySecrets().secrets;
  const make=()=>createExternalAiRuntime({appDataDir:dir,platform:'darwin',secrets,
    verifier:new ExternalAiOwnerProofVerifier(OWNER_KEY,()=>clock),adapters:{jev:{async checkKey(){return 'ready';}}},env:{},now:()=>clock});
  const rt=make();
  const {keyId}=await rt.keyrings.jev.add({key:'jev-fixture-key-used-only-in-tests',label:'Jev',expectedRevision:rt.keyrings.jev.listSync().revision});
  await handleExternalAiOwnerRequest(signed('jev','check',{keyId}),rt);
  const first=routingEnable(rt.serviceView('jev'))!;
  expect(first.operation).toBe('on');
  await handleExternalAiOwnerRequest(signed('jev','on',first.args),rt);
  for(let i=0;i<100;i++){
    const recheck=reviewRouting([first],await rt.view('jev'));
    expect(recheck).toEqual({changed:false,pending:[],already:['jev']});
  }
  expect(rt.audit.events(10).filter(e=>e.event==='on')).toHaveLength(1);

  const restarted=make();
  const current=restarted.serviceView('jev');
  expect(current).toMatchObject({state:'paused-after-restart',armed:false,consent:{current:true}});
  const resume=routingEnable(current)!;
  expect(resume.operation).toBe('arm');
  const snapshot=await restarted.view('jev');
  expect(reviewRouting([resume],snapshot).pending).toEqual([resume]);
  expect(reviewRouting([first],snapshot).changed).toBe(true);
  for(const invalid of [null,{...snapshot,services:[current,current]},...[
    {hold:true},{ownerProof:'unavailable' as const},{revision:'1111111111111111'},{epoch:current.epoch+1},
    {consent:{version:current.consent.version+1,current:true}},{armed:true},{keys:[]},
  ].map(patch=>({...snapshot,services:[{...current,...patch}]}))]){
    expect(reviewRouting([resume],invalid)).toMatchObject({changed:true,pending:[]});
  }
  expect(restarted.effective('jev')).toBe(false);
  await handleExternalAiOwnerRequest(signed('jev','arm',resume.args),restarted);
  expect(restarted.effective('jev')).toBe(true);
  expect(reviewRouting([resume],await restarted.view('jev')).pending).toHaveLength(0);
  await restarted.off('jev','card');
  expect(reviewRouting([resume],await restarted.view('jev'))).toMatchObject({changed:true,pending:[]});
});

test('verified Jev checks can repeat without app spacing or a 24-check quota',async()=>{
  const rt=createExternalAiRuntime({appDataDir:appData(),platform:'darwin',secrets:memorySecrets().secrets,
    verifier:new ExternalAiOwnerProofVerifier(OWNER_KEY,()=>clock),adapters:{jev:{async checkKey(){return 'ready';}}},env:{},now:()=>clock});
  const {keyId}=await rt.keyrings.jev.add({key:'jev-fixture-key-used-only-in-tests',label:'Jev',expectedRevision:rt.keyrings.jev.listSync().revision});
  for (let n=0;n<25;n++) expect(await handleExternalAiOwnerRequest(signed('jev','check',{keyId}),rt)).toMatchObject({checkResult:'ready'});
  expect(Object.values(rt.usage.jev.snapshot().checks)).toEqual([25]);
  expect(rt.state('jev')).toBe('off');
});

test('Jev key setup leaves routing off until the owner accepts its current consent',async()=>{
  const {secrets}=memorySecrets();
  const apiKey='jev-fixture-key-used-only-in-tests';
  const adapter=createJevConnectionAdapter(async request=>{
    expect(request.key).toBe(apiKey);
    expect(request.host).toBe(EXTERNAL_AI_SERVICES.jev.hosts[0]!);
    expect(request.path).toBe('/v1/systemone');
    expect(request.beforeFetch()).toBe(true);
    expect(JSON.parse(request.body!)).toMatchObject({state:'The sample text contains the word blue.',questions:{connection:{type:'noul'}}});
    return {ok:true,status:200,json:{model:'jev-test',answers:{connection:{type:'noul',noul:0.98}}},
      retryAfterSeconds:null,bytes:80,sentBytes:80};
  });
  const rt=createExternalAiRuntime({appDataDir:appData(),platform:'darwin',secrets,
    verifier:new ExternalAiOwnerProofVerifier(OWNER_KEY,()=>clock),adapters:{jev:adapter},env:{},now:()=>clock});
  const args={key:apiKey,label:'Jev',expectedRevision:rt.keyrings.jev.listSync().revision};
  expect(await refused(handleExternalAiRequest({service:'jev',operation:'add-key',args},rt))).toMatchObject({status:403});
  const saved=await handleExternalAiOwnerRequest(signed('jev','add-key',args),rt) as {keyId:string;view:ExternalAiServiceView};
  expect(saved.view).toMatchObject({credentialSetupAvailable:true,available:true,state:'off',armed:false});
  expect(JSON.stringify(saved)).not.toContain(apiKey);
  const checked=await handleExternalAiOwnerRequest(signed('jev','check',{keyId:saved.keyId}),rt);
  expect(checked).toMatchObject({checkResult:'ready',view:{keys:[{state:'ready'}]}});
  expect(rt.begin('jev')).toEqual({ok:false,code:'EXT_AI_OFF'});
  expect(await refused(handleExternalAiOwnerRequest(signed('jev','on',{consentVersion:1,expectedRevision:saved.view.revision,expectedEpoch:0}),rt)))
    .toMatchObject({code:'EXT_AI_NEEDS_CONSENT'});
  const on=await handleExternalAiOwnerRequest(signed('jev','on',{
    consentVersion:EXTERNAL_AI_SERVICES.jev.consentVersion,expectedRevision:saved.view.revision,expectedEpoch:0,
  }),rt);
  expect(on).toMatchObject({view:{state:'on',armed:true}});
});

test('a valid proof turns on only with a checked key and current consent; a restart needs 「다시 켜기」 only',async()=>{
  const dir=appData();const {secrets,store}=memorySecrets();const rt=runtime(dir,{secrets});
  const {keyId}=await owner(rt,'add-key',{key:FAKE_KEY,label:'개인',expectedRevision:revision(rt)});
  expect(await refused(owner(rt,'on',{consentVersion:1,expectedRevision:revision(rt),expectedEpoch:0}))).toMatchObject({code:'EXT_AI_NEEDS_KEY'});
  await owner(rt,'check',{keyId});
  expect(await refused(owner(rt,'on',{consentVersion:0,expectedRevision:revision(rt),expectedEpoch:0}))).toMatchObject({code:'EXT_AI_NEEDS_CONSENT'});
  expect(await refused(owner(rt,'on',{consentVersion:1,expectedRevision:'0000000000000000',expectedEpoch:0}))).toMatchObject({code:'EXT_AI_REVISION_CHANGED'});
  const on=await owner(rt,'on',{consentVersion:1,expectedRevision:revision(rt),expectedEpoch:0});
  expect([on.view.state,on.view.mode,on.view.armed,on.view.lastSwitch?.to,on.view.lastSwitch?.source]).toEqual(['on','on',true,'on','owner']);
  const restarted=runtime(dir,{secrets});
  expect(restarted.state('tavily')).toBe('paused-after-restart');
  const armed=await handleExternalAiOwnerRequest(signed('tavily','arm',{expectedEpoch:0}),restarted) as {view:ExternalAiServiceView};
  expect([armed.view.state,armed.view.armed,armed.view.consent.current]).toEqual(['on',true,true]);
  // The key lives only in the keychain; no file under external-ai/ carries any 4-character slice of it.
  expect([...store.values()]).toEqual([FAKE_KEY]);
  const files=readdirSync(join(dir,'external-ai'),{recursive:true,withFileTypes:true}).filter(e=>e.isFile());
  expect(files.length).toBeGreaterThan(3);
  for(const f of files){
    const path=join(f.parentPath,f.name);
    expect(statSync(path).mode&0o077).toBe(0);
    const text=readFileSync(path,'utf8');
    for(let i=0;i+8<=FAKE_KEY.length;i++)expect([f.name,text.includes(FAKE_KEY.slice(i,i+8))]).toEqual([f.name,false]);
  }
  const json=JSON.stringify(await restarted.view());
  for(let i=0;i+8<=FAKE_KEY.length;i++)expect([FAKE_KEY.slice(i,i+8),json.includes(FAKE_KEY.slice(i,i+8))]).toEqual([FAKE_KEY.slice(i,i+8),false]);
});

test('epoch: OFF bumps it, a stale on or arm is refused and stays off',async()=>{
  const rt=runtime(appData());
  await turnedOn(rt);
  const stale=rt.switches.tavily.epoch();
  await handleExternalAiRequest({service:'tavily',operation:'off',source:'workroom-menu'},rt);
  expect(rt.switches.tavily.epoch()).toBe(stale+1);
  expect(await refused(owner(rt,'on',{consentVersion:1,expectedRevision:revision(rt),expectedEpoch:stale}))).toMatchObject({code:'EXT_AI_REVISION_CHANGED'});
  expect(await refused(owner(rt,'arm',{expectedEpoch:stale}))).toMatchObject({code:'EXT_AI_REVISION_CHANGED'});
  expect(rt.state('tavily')).toBe('off');
  expect(await refused(owner(rt,'arm',{expectedEpoch:stale+1}))).toMatchObject({code:'EXT_AI_OFF'});
});

test('selected re-enable binds consent, key revision and disable epoch without checking the provider',async()=>{
  const dir=appData(),{secrets}=memorySecrets();
  await turnedOn(runtime(dir,{secrets}));
  let providerCalls=0;
  const rt=runtime(dir,{secrets,adapter:{async checkKey(){providerCalls++;return 'ready';}}});
  const snapshot={consentVersion:1,expectedRevision:revision(rt),expectedEpoch:0};
  expect(rt.state('tavily')).toBe('paused-after-restart');
  expect(await refused(owner(rt,'arm',{...snapshot,consentVersion:0}))).toMatchObject({code:'EXT_AI_NEEDS_CONSENT'});
  expect(await refused(owner(rt,'arm',{...snapshot,expectedRevision:'0000000000000000'}))).toMatchObject({code:'EXT_AI_REVISION_CHANGED'});
  expect(rt.state('tavily')).toBe('paused-after-restart');
  const request=signed('tavily','arm',snapshot);
  expect(await handleExternalAiOwnerRequest(request,rt)).toMatchObject({view:{state:'on'}});
  expect(await refused(handleExternalAiOwnerRequest(request,rt))).toMatchObject({code:'EXT_AI_OWNER_REQUIRED'});
  await rt.off('tavily','card');
  expect(await refused(owner(rt,'arm',snapshot))).toMatchObject({code:'EXT_AI_REVISION_CHANGED'});
  expect(rt.state('tavily')).toBe('off');
  expect(providerCalls).toBe(0);
});

test('key checks: a UI token only, one per 60 s, and only a token-checked check clears the hold',async()=>{
  const rt=runtime(appData());
  const {keyId}=await owner(rt,'add-key',{key:FAKE_KEY,label:'개인',expectedRevision:revision(rt)});
  rt.hold.set('error');
  expect(await refused(owner(rt,'check',{keyId},'ext-ai-v1'))).toMatchObject({code:'EXT_AI_OWNER_REQUIRED',status:403});
  expect(await refused(owner(rt,'cleanup',{},'ext-ai-v1'))).toMatchObject({code:'EXT_AI_OWNER_REQUIRED',status:403});
  expect(await refused(handleExternalAiRequest({service:'tavily',operation:'view',cleanup:true},rt))).toMatchObject({status:409});
  expect(rt.hold.held()).toBe(true);
  const checked=await owner(rt,'check',{keyId});
  expect(rt.hold.held()).toBe(false);
  expect(checked.view.keys.map(k=>[k.keyId,k.state])).toEqual([[keyId!,'ready']]);
  expect(await refused(owner(rt,'check',{keyId}))).toMatchObject({code:'EXT_AI_CHECK_TOO_SOON'});
  clock+=61_000;
  const rejecting=runtime(appData(),{adapter:{async checkKey(){return 'rejected';}}});
  const second=await owner(rejecting,'add-key',{key:FAKE_KEY,label:'개인',expectedRevision:revision(rejecting)});
  expect((await owner(rejecting,'check',{keyId:second.keyId})).view.state).toBe('off');
  expect(rejecting.audit.events(10).map(e=>[e.event,e.source])).toEqual([['add-key','owner'],['key-rejected','check']]);
  // No adapter (Round 1): the check is not ready even with a valid token.
  const noAdapter=runtime(appData(),{adapter:null});
  expect(await refused(owner(noAdapter,'check',{keyId:'xk_0011223344556677'}))).toMatchObject({code:'EXT_AI_NOT_READY'});
});

test('owner key edits keep the revision CAS and the label rule',async()=>{
  const rt=runtime(appData());
  const a=await owner(rt,'add-key',{key:FAKE_KEY,label:'개인',expectedRevision:revision(rt)});
  const b=await owner(rt,'add-key',{key:'tvly-FAKE-TEST-KEY-111111111111111111',label:'회사',monthlyCap:50,expectedRevision:revision(rt)});
  expect(b.view.keys.map(k=>[k.label,k.monthlyCap])).toEqual([['개인',1000],['회사',50]]);
  expect(await refused(owner(rt,'add-key',{key:'tvly-FAKE-TEST-KEY-222222222222222222',label:'tvly-FAKE-TEST-KEY-2222',expectedRevision:revision(rt)})))
    .toMatchObject({code:'EXT_AI_REQUEST_INVALID'});
  expect(await refused(owner(rt,'reorder',{keyIds:[b.keyId,a.keyId],expectedRevision:'0000000000000000'}))).toMatchObject({code:'EXT_AI_REVISION_CHANGED'});
  const reordered=await owner(rt,'reorder',{keyIds:[b.keyId,a.keyId],expectedRevision:revision(rt)});
  expect(reordered.view.keys.map(k=>k.label)).toEqual(['회사','개인']);
  const renamed=await owner(rt,'set-key',{keyId:a.keyId,label:'집',monthlyCap:null,expectedRevision:revision(rt)});
  expect(renamed.view.keys.map(k=>k.label)).toEqual(['회사','집']);
  const removed=await owner(rt,'remove-key',{keyId:b.keyId,expectedRevision:revision(rt)});
  expect(removed.view.keys.map(k=>k.label)).toEqual(['집']);
  expect(await refused(owner(rt,'acknowledge',{consentVersion:2}))).toMatchObject({code:'EXT_AI_NEEDS_CONSENT'});
  expect((await owner(rt,'acknowledge',{consentVersion:1})).view.consent.current).toBe(true);
});

test('13-5: begin then OFF before the send closes the gate, and five concurrent begins give four tickets',async()=>{
  const dir=appData();const rt=runtime(dir);
  const keyId=await turnedOn(rt);
  const results=[0,1,2,3,4].map(()=>rt.begin('tavily'));
  expect(results.filter(r=>r.ok).length).toBe(4);
  expect(results.filter(r=>!r.ok)).toEqual([{ok:false,code:'EXT_AI_BUSY'}]);
  for(const r of results)if(r.ok)r.ticket.settle(false);
  let fetched=0;
  const fakeFetch=(async()=>{fetched+=1;return new Response('{}');}) as unknown as typeof fetch;
  const host=EXTERNAL_AI_SERVICES.tavily.hosts[0]!;
  const request=(ticket:{signal:AbortSignal;stillOn():boolean})=>({service:'tavily' as const,host,path:'/search',method:'POST' as const,operation:'search',
    key:FAKE_KEY,body:'{"query":"x"}',signal:ticket.signal,deadlineMs:1000,beforeFetch:()=>ticket.stillOn()});
  // OFF aborts the in-flight signal.
  const one=rt.begin('tavily');if(!one.ok)throw Error('no ticket');
  expect(one.ticket.stillOn()).toBe(true);
  await rt.off('tavily','run-tool');
  expect(one.ticket.stillOn()).toBe(false);
  expect(await externalAiSend(request(one.ticket),{fetch:fakeFetch,env:{}})).toMatchObject({ok:false,sent:false});
  one.ticket.settle(false);
  // A switch file flipped to off elsewhere: the signal is not aborted, the gate still closes.
  const again=runtime(dir);
  await owner(again,'on',{consentVersion:1,expectedRevision:revision(again),expectedEpoch:0});
  const two=again.begin('tavily');if(!two.ok)throw Error('no ticket');
  writeFileSync(join(externalAiServiceDir(dir,'tavily'),'switch.json'),JSON.stringify({version:1,mode:'off',consentVersion:1,updatedAt:'2026-12-08T00:00:00.000Z'}),{mode:0o600});
  expect(two.ticket.signal.aborted).toBe(false);
  expect(await externalAiSend(request(two.ticket),{fetch:fakeFetch,env:{}})).toMatchObject({ok:false,failure:'gate-closed',sent:false});
  expect(fetched).toBe(0);
  void keyId;
});
