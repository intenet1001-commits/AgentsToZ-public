import {Buffer} from 'node:buffer';
import {createHash,verify} from 'node:crypto';
import {accessPlanBytes,exact,type AccessPlan} from './accessProtocol';
import {b64,demand,hash,publicKey,uuid} from './protocol';

export const PHONE_INVITE_MS=120_000;
export const PHONE_INVITE_CAPABILITIES=['screen.view','screen.control','agent.communicate','teams.run'] as const;
export const PHONE_INVITE_PROOF=Buffer.from('agentstoz.community-access.phone-invite-proof/v1\0');
const APP_ATTEST_DOMAIN=Buffer.from('agentstoz.community-access.phone-invite-attestation/v1\0');

export function phoneInviteHash(token:unknown):string {
  demand(b64(token,43).length===32,'PHONE_INVITE_INVALID');return hash(token as string);
}
export function phoneInviteRedemption(value:unknown):{inviteHash:string;administrator:boolean;keyId:unknown;object:unknown;phoneProof:unknown;sessionPublicKey:string} {
  exact(value,['kind','invite','administrator','attestation','phoneProof','sessionPublicKey']);
  demand(value.kind==='preapproved-phone-v1'&&typeof value.administrator==='boolean'&&typeof value.sessionPublicKey==='string','PHONE_INVITE_INVALID');
  exact(value.attestation,['keyId','object']);
  publicKey(value.sessionPublicKey);
  return {inviteHash:phoneInviteHash(value.invite),administrator:value.administrator,keyId:value.attestation.keyId,object:value.attestation.object,phoneProof:value.phoneProof,sessionPublicKey:value.sessionPublicKey};
}
export function phoneInviteBinding(communityId:string,inviteHash:string,administrator:boolean,plan:AccessPlan,sessionPublicKey:string):Buffer {
  demand(uuid(communityId)&&/^[0-9a-f]{64}$/.test(inviteHash));
  return Buffer.from(JSON.stringify([1,communityId,plan.profileId,inviteHash,administrator,hash(accessPlanBytes(plan)),sessionPublicKey]));
}
export function phoneInviteAttestationHash(binding:Buffer,proof:Buffer):Buffer {
  return createHash('sha256').update(APP_ATTEST_DOMAIN).update(binding).update(proof).digest();
}
export function checkPhoneInviteProof(binding:Buffer,value:unknown,plan:AccessPlan):Buffer {
  const raw=b64(value,86);demand(raw.length===64&&verify('sha256',Buffer.concat([PHONE_INVITE_PROOF,binding]),
    {key:publicKey(plan.biometricKey).export({format:'pem',type:'spki'}),dsaEncoding:'ieee-p1363'},raw),'PHONE_INVITE_PROOF_INVALID');
  return raw;
}
