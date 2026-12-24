import {expect,test} from 'bun:test';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {SeatProofVerifier,seatOwnerKey,seatProof} from '../src/communitySeatProof';

// PLAN 4-3 (2026-11-29): a seat write reaches the database only with the app's Touch ID-gated proof.
test('the sidecar and the app sign the same bytes',()=>{
  const vector=readFileSync(join(import.meta.dir,'fixtures/community-seat-proof.txt'),'utf8').trim();
  expect(seatProof(Buffer.alloc(32,7),'seat-alias',1_700_000_000_000,'00ff','{"alias":"회사"}')).toBe(vector);
});
test('only a fresh, valid, unused proof passes; a dev server without the key refuses everything',()=>{
  const key=randomBytes(32);let now=1_000_000;
  const v=new SeatProofVerifier(key,()=>now);
  const nonce='ab'.repeat(16),argsJson='{"number":3}';
  const body={seatOperation:'seat-create',argsJson,issuedAt:now,nonce,proof:seatProof(key,'seat-create',now,nonce,argsJson)};
  expect(v.verify(body)).toEqual({operation:'seat-create',args:{number:3}});
  expect(()=>v.verify(body)).toThrow(/Touch ID/);
  const n2='cd'.repeat(16);
  expect(()=>v.verify({...body,nonce:n2,proof:seatProof(randomBytes(32),'seat-create',now,n2,argsJson)})).toThrow(/Touch ID/);
  expect(()=>v.verify({...body,nonce:n2,argsJson:'{"number":4}',proof:seatProof(key,'seat-create',now,n2,argsJson)})).toThrow(/Touch ID/);
  expect(()=>v.verify({...body,seatOperation:'lease-renew',nonce:n2,proof:seatProof(key,'lease-renew',now,n2,argsJson)})).toThrow(/Touch ID/);
  const old=now;now+=61_000;
  expect(()=>v.verify({...body,nonce:n2,issuedAt:old,proof:seatProof(key,'seat-create',old,n2,argsJson)})).toThrow(/오래되어/);
  expect(()=>new SeatProofVerifier(null).verify(body)).toThrow(/Touch ID/);
  const env:Record<string,string|undefined>={PORTMGR_SEAT_OWNER_KEY:'z'.repeat(64)};
  const fromEnv={supplied:false,seatOwner:null};
  expect(seatOwnerKey(fromEnv,env)).toBeNull();expect(env.PORTMGR_SEAT_OWNER_KEY).toBeUndefined();
  expect(seatOwnerKey(fromEnv,{PORTMGR_SEAT_OWNER_KEY:'e'.repeat(64)})).toEqual(Buffer.alloc(32,0xee));
  // With a descriptor the environment is never the key, even when the descriptor carried none.
  for(const [seatOwner,want] of [[null,null],['f'.repeat(64),Buffer.alloc(32,0xff)]] as const){
    const stale:Record<string,string|undefined>={PORTMGR_SEAT_OWNER_KEY:'e'.repeat(64)};
    expect(seatOwnerKey({supplied:true,seatOwner},stale)).toEqual(want);expect(stale.PORTMGR_SEAT_OWNER_KEY).toBeUndefined();
  }
});

test('a Hall report change accepts the native owner proof once and rejects altered report times',()=>{
  const key=Buffer.alloc(32,7),issuedAt=1_700_000_000_000;
  const verifier=new SeatProofVerifier(key,()=>issuedAt);
  const body={seatOperation:'hall-schedule-save',issuedAt,nonce:'abababababababababababababababab',
    argsJson:'{"expectedRevision":null,"reportMinutes":[387,725],"timeZone":"Asia/Seoul"}',
    proof:'dd227c7ebf5b06837603cf1565cf7ec004b50f9bc747fcbd286e90559316d729'};
  expect(()=>verifier.verify({...body,argsJson:body.argsJson.replace('387','388')})).toThrow(/Touch ID/);
  expect(verifier.verify(body)).toEqual({operation:'hall-schedule-save',
    args:{expectedRevision:null,reportMinutes:[387,725],timeZone:'Asia/Seoul'}});
  expect(()=>verifier.verify(body)).toThrow(/Touch ID/);
});
