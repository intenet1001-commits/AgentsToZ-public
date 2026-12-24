import {expect,test} from 'bun:test';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {seatProof} from '../src/communitySeatProof';
import {screenScopeProof} from '../src/screenWorkroomScopeProof';
import {EXTERNAL_AI_PROOF_LABEL,EXTERNAL_AI_UI_TOKEN_LABEL,ExternalAiOwnerError,ExternalAiOwnerProofVerifier,externalAiProof,externalAiProofMessage} from '../src/external-ai/ownerProof';
import {requestExternalAiOwnerKey,type VerifiedMainLink} from '../src/external-ai/ownerKey';

// Only a person at this Mac turns an external AI service on (외부 AI 서비스 스위치 R1, §0.3, 비평 1/2).
test('the sidecar and the app sign the same bytes, under a label of their own',()=>{
  const vector=readFileSync(join(import.meta.dir,'fixtures/external-ai-owner-proof.txt'),'utf8').trim();
  const key=Buffer.alloc(32,7);
  expect(externalAiProofMessage('ext-ai-v1','tavily','on',1_700_000_000_000,'00ff','{"consentVersion":1}'))
    .toBe('ext-ai-v1\ntavily\non\n1700000000000\n00ff\n{"consentVersion":1}');
  const proof=externalAiProof(key,'ext-ai-v1','tavily','on',1_700_000_000_000,'00ff','{"consentVersion":1}');
  expect(proof).toBe(vector);
  expect(proof).not.toBe(seatProof(key,'on',1_700_000_000_000,'00ff','{"consentVersion":1}'));
  expect(proof).not.toBe(screenScopeProof(key,1_700_000_000_000,'00ff','{"consentVersion":1}'));
  expect(externalAiProof(key,'ext-ai-ui-v1','tavily','on',1_700_000_000_000,'00ff','{"consentVersion":1}')).not.toBe(proof);
  expect([EXTERNAL_AI_PROOF_LABEL,EXTERNAL_AI_UI_TOKEN_LABEL]).toEqual(['ext-ai-v1','ext-ai-ui-v1']);
});

function signed(key:Buffer,now:number,o:{label?:'ext-ai-v1'|'ext-ai-ui-v1';service?:string;op?:string;args?:string;nonce?:string}={}){
  const label=o.label??'ext-ai-v1',service=o.service??'tavily',op=o.op??'on',argsJson=o.args??'{"consentVersion":1,"expectedRevision":"0000000000000000","expectedEpoch":0}';
  const nonce=o.nonce??randomBytes(16).toString('hex');
  return {service,ownerOperation:op,argsJson,issuedAt:now,nonce,label,proof:externalAiProof(key,label,service,op,now,nonce,argsJson)};
}
const code=(f:()=>unknown)=>{try{f();}catch(e){expect(e).toBeInstanceOf(ExternalAiOwnerError);return (e as ExternalAiOwnerError).code;}return 'accepted';};

test('only a fresh, matching, unused proof passes',()=>{
  const key=randomBytes(32);let now=1_000_000;
  const v=new ExternalAiOwnerProofVerifier(key,()=>now);
  expect(v.available).toBe(true);
  const body=signed(key,now);
  expect(v.verify(body)).toEqual({label:'ext-ai-v1',service:'tavily',operation:'on',args:{consentVersion:1,expectedRevision:'0000000000000000',expectedEpoch:0}});
  expect(code(()=>v.verify(body))).toBe('EXT_AI_OWNER_REQUIRED'); // nonce reused
  const fresh=()=>signed(key,now);
  for(const change of [{service:'jev'},{ownerOperation:'arm'},{argsJson:'{"consentVersion":2}'},{issuedAt:now+1},{nonce:'ab'.repeat(16)},{label:'ext-ai-ui-v1'}])
    expect(code(()=>v.verify({...fresh(),...change}))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(code(()=>v.verify(signed(randomBytes(32),now)))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(code(()=>v.verify(signed(key,now,{op:'delete-everything'})))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(code(()=>v.verify(signed(key,now,{service:'openai'})))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(code(()=>v.verify(signed(key,now,{args:JSON.stringify({x:'가'.repeat(1100)})})))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(code(()=>v.verify(signed(key,now,{args:'[1]'})))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(code(()=>v.verify({...fresh(),extra:1}))).toBe('EXT_AI_OWNER_REQUIRED');
  const old=signed(key,now);now+=61_000;
  expect(code(()=>v.verify(old))).toBe('EXT_AI_OWNER_EXPIRED');
  expect(code(()=>new ExternalAiOwnerProofVerifier(null).verify(signed(key,now)))).toBe('EXT_AI_OWNER_UNAVAILABLE');
});

test('a UI token never authorizes a sheet operation, and a sheet proof never stands in for a UI token',()=>{
  const key=randomBytes(32);const now=5_000_000;
  const v=new ExternalAiOwnerProofVerifier(key,()=>now);
  expect(code(()=>v.verify(signed(key,now,{label:'ext-ai-ui-v1',op:'on'})))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(code(()=>v.verify(signed(key,now,{label:'ext-ai-v1',op:'check',args:'{"keyId":"xk_00112233445566aa"}'})))).toBe('EXT_AI_OWNER_REQUIRED');
  expect(v.verify(signed(key,now,{label:'ext-ai-ui-v1',op:'check',args:'{"keyId":"xk_00112233445566aa"}'})).operation).toBe('check');
  expect(v.verify(signed(key,now,{label:'ext-ai-ui-v1',op:'cleanup',args:'{}'})).label).toBe('ext-ai-ui-v1');
});

test('setKey makes a keyless verifier available once',()=>{
  const key=randomBytes(32);const v=new ExternalAiOwnerProofVerifier(null,()=>1);
  expect(v.available).toBe(false);
  v.setKey(key);expect(v.available).toBe(true);
  v.setKey(randomBytes(32)); // a second key is ignored
  expect(v.verify(signed(key,1)).operation).toBe('on');
});

function link(o:{before?:boolean;after?:boolean;reply?:unknown;delay?:number;throws?:boolean}={}):VerifiedMainLink&{asked:unknown[]}{
  let verified=o.before??true;const asked:unknown[]=[];
  return {asked,get verifiedMain(){return verified;},
    async request(v:Record<string,unknown>){
      asked.push(v);
      if(o.delay)await Bun.sleep(o.delay);
      if(o.throws)throw Error('link');
      verified=o.after??true;
      return o.reply??{key:'ab'.repeat(32)};
    }};
}
test('the owner key comes only from a verified main, before and after its one reply',async()=>{
  const ok={bundled:true,platform:'darwin'};
  const good=link();
  expect((await requestExternalAiOwnerKey(good,ok))?.toString('hex')).toBe('ab'.repeat(32));
  expect(good.asked).toEqual([{operation:'external-ai-owner-key'}]);
  expect(await requestExternalAiOwnerKey(null,ok)).toBeNull();
  for(const l of [link({before:false}),link({after:false}),link({reply:{refused:true}}),link({reply:{key:'ab'.repeat(31)+'a'}}),
    link({reply:{key:'ab'.repeat(32)+'a'}}),link({reply:{key:'AB'.repeat(32)}}),link({reply:{key:'ab'.repeat(32),extra:1}}),
    link({reply:{success:false,code:'operation-not-allowed'}}),link({throws:true})]){
    expect(await requestExternalAiOwnerKey(l,ok)).toBeNull();
  }
  expect(link({before:false}).asked).toEqual([]);
  const slow=link({delay:200});
  const started=Date.now();
  expect(await requestExternalAiOwnerKey(slow,{...ok,deadlineMs:30})).toBeNull();
  expect(Date.now()-started).toBeLessThan(150);
  expect(await requestExternalAiOwnerKey(link(),{bundled:false,platform:'darwin'})).toBeNull();
  expect(await requestExternalAiOwnerKey(link(),{bundled:true,platform:'linux'})).toBeNull();
  const v=new ExternalAiOwnerProofVerifier(await requestExternalAiOwnerKey(link({after:false}),ok));
  expect(v.available).toBe(false);
});
