import {describe, expect, test} from 'bun:test';
import {
  communityLocalConsentPayload, communityLocalConsentSigningBytes, verifyCommunityLocalConsent,
} from '../src/communityLocalConsent';
import {communityBase64} from '../src/communityAccessClient';
import golden from './fixtures/community-local-consent-golden.json';

describe('local consent receipt v1', () => {
  test('recreates the shared canonical payload and verifies the software-key signature', async () => {
    const body = await verifyCommunityLocalConsent(golden.valid, golden.binding);
    expect<unknown[]>([1, body.consentId, body.communityId, body.profileId, body.deviceId, body.planDigest, body.keyEpoch, body.items, body.issuedAt])
      .toEqual(golden.tuple);
    const payload = communityLocalConsentPayload(body);
    expect(new TextDecoder().decode(payload)).toBe(golden.canonicalPayload);
    expect(communityBase64(communityLocalConsentSigningBytes(payload))).toBe(golden.signingBytes);
  });

  test('serializes reviewed items even when the input has a custom JSON hook', async () => {
    const body = await verifyCommunityLocalConsent(golden.valid, golden.binding);
    const items = Object.assign([...body.items], {toJSON: () => ['community.enroll']});
    expect(new TextDecoder().decode(communityLocalConsentPayload({...body, items}))).toBe(golden.canonicalPayload);
  });

  for (const {name, envelope} of golden.invalid) {
    test(`refuses ${name}`, async () => {
      await expect(verifyCommunityLocalConsent(envelope, golden.binding)).rejects.toThrow();
    });
  }
  for (const {name, binding} of golden.wrongBindings) {
    test(`refuses ${name}`, async () => {
      await expect(verifyCommunityLocalConsent(golden.valid, binding)).rejects.toThrow();
    });
  }
});
