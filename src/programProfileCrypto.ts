import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {profileData, profileEnvelope, profileId, profileRevision, profileSecret, type ProfileData, type ProfileEnvelope} from './programProfileProtocol';

export const createProfileSecret = () => randomBytes(32).toString('base64url');

function context(id: string, revision: number) {
  return Buffer.from(`agentstoz:program-profile:v1\0${profileId(id)}\0${profileRevision(revision)}`);
}

export function sealProfile(id: string, revision: number, key: string, data: ProfileData): ProfileEnvelope {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(profileSecret(key), 'base64url'), nonce);
  cipher.setAAD(context(id, revision));
  const body = Buffer.concat([cipher.update(JSON.stringify(profileData(data)), 'utf8'), cipher.final()]);
  return {revision, nonce: nonce.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), data: body.toString('base64url')};
}

export function openProfile(id: string, key: string, value: ProfileEnvelope): ProfileData {
  const envelope = profileEnvelope(value);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(profileSecret(key), 'base64url'),
    Buffer.from(envelope.nonce, 'base64url'), {authTagLength: 16});
  decipher.setAAD(context(id, envelope.revision));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64url')), decipher.final()]);
  return profileData(JSON.parse(plaintext.toString('utf8')));
}
