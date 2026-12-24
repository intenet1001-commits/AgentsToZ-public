// A public Apple-signed sample copied from the existing Swift vector plus the same inspector in local Workerd.
import {Miniflare,Log,LogLevel} from 'miniflare';
import {strict as assert} from 'node:assert';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const source=await readFile(new URL('../../../native/screen-control/Tests/ScreenControlCoreTests/AppAttestVectors.swift',import.meta.url),'utf8');
const vector={
  keyId:Buffer.from(source.match(/let keyID = Data\(base64Encoded: "([^"]+)"/)?.[1]??'','base64').toString('base64url'),
  object:Buffer.from((source.match(/let attestation = Data\(base64Encoded: \[([\s\S]+?)\]\.joined\(\)\)/)?.[1]?.match(/"[^"]+"/g)??[]).map(v=>v.slice(1,-1)).join(''),'base64').toString('base64url'),
  challenge:source.match(/let clientDataHash = Data\(base64Encoded: "([^"]+)"/)?.[1],
  at:1_605_996_780_000,
};
assert(vector.keyId.length===43&&vector.object.length>1000&&vector.challenge);
const temp=await mkdtemp(join(tmpdir(),'community-phone-attest-worker-'));let worker;
try{
  const entry=join(temp,'attestation.js'),module=fileURLToPath(new URL('../src/phoneInviteAttestation.ts',import.meta.url));
  await writeFile(entry,`import {verifyAppAttestation,verifyPhoneInviteAttestation} from ${JSON.stringify(module)};
import {Buffer} from 'node:buffer';
export default {async fetch(request){
 const {keyId,object,challenge,at,mode} = await request.json();
 try {
  const digest = Buffer.from(challenge,'base64');
  if(mode==='production') verifyPhoneInviteAttestation(keyId,object,digest,at);
  else verifyAppAttestation(keyId,object,digest,at,['6MURL8TA57.de.vincent-haupert.apple-appattest-poc'],Buffer.from('appattestdevelop'));
  return Response.json({ok:true});
 } catch(error) { return Response.json({error:error.message},{status:400}); }
}};`);
  const built=await Bun.build({entrypoints:[entry],target:'browser',external:['node:*']});assert(built.success);
  worker=new Miniflare({cf:false,script:await built.outputs[0].text(),modules:true,
    compatibilityDate:'2026-07-29',compatibilityFlags:['nodejs_compat'],port:0,host:'127.0.0.1',log:new Log(LogLevel.ERROR),
    outboundService:async()=>{throw Error('unexpected outbound request');}});
  const call=async(overrides={})=>{const response=await worker.dispatchFetch('https://community.invalid/fixture',{method:'POST',body:JSON.stringify({...vector,...overrides})});return response.json();};
  assert.deepEqual(await call(),{ok:true},'the pinned Apple root and signature validate in the actual Workerd runtime');
  for(const change of [{mode:'production'},{at:1_800_000_000_000},{challenge:Buffer.alloc(32).toString('base64')},
    {keyId:Buffer.alloc(32).toString('base64url')},{object:vector.object.slice(0,140)}]){
    assert.deepEqual(await call(change),{error:'PHONE_ATTESTATION_INVALID'});
  }
  console.log('PASS: Apple-signed App Attest vector verified in Workerd; wrong app, epoch, nonce, key and malformed CBOR refused');
}finally{await worker?.dispose();await rm(temp,{recursive:true,force:true});}
