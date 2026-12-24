import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {communityBase64, CommunityAccessReply} from '../src/communityAccessClient';
import {CommunityComponentAuthorization} from '../src/communityComponentIdentity';
import {communityLocalConsentPayload, communityLocalConsentSigningBytes} from '../src/communityLocalConsent';
import {CommunityLocalConsentSetup, currentCommunityConsentPlanDigest, parseCommunityLocalConsentSetup} from '../src/communityLocalConsentSetup';

test('a matching local approval applies selected settings once, and a restart keeps the result', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'atz-local-consent-'));
  const path = join(folder, 'setup.sqlite');
  const clock = Date.now();
  const [issuer, host, owner, operation, control] = await Promise.all(Array.from({length: 5}, () => crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign','verify'])));
  const point = async (key: CryptoKey) => communityBase64(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
  const sign = async (key: CryptoKey, bytes: Uint8Array<ArrayBuffer>) => communityBase64(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'}, key, bytes)));
  const body = {version: 1, communityId: crypto.randomUUID(), profileId: crypto.randomUUID(), enrollmentId: crypto.randomUUID(), deviceId: crypto.randomUUID(),
    agentDeviceId: crypto.randomUUID(), deviceKind:'desktop', name:'검증 Mac', hostPublicKey:await point(host!.publicKey), publicKey:await point(operation!.publicKey),
    biometricPublicKey:await point(owner!.publicKey), controlKey:await point(control!.publicKey), capabilities:['agent.communicate'], revision:1,
    keyEpoch:1, issuedAt:clock, expiresAt:clock+90_000};
  async function authorization(revision: number) {
    const requestId = crypto.randomUUID();
    const payload = JSON.stringify([2, 'authorization', requestId, clock, {...body, revision}]);
    const signature = await sign(issuer!.privateKey, new TextEncoder().encode('agentstoz.community-access.response/v2\0'+payload));
    const wrapped = {payload:communityBase64(new TextEncoder().encode(payload)),signature};
    const reply = await CommunityAccessReply.verify(wrapped, await point(issuer!.publicKey), requestId, clock);
    return CommunityComponentAuthorization.fromReply(reply, body.profileId, body.deviceId, clock);
  }
  const auth = await authorization(1);
  let current = auth;
  const identity = {currentAuthorization: async () => current, verifyAuthorization:async () => auth};
  const effects: string[] = [];
  let unblock!: () => void;
  const block = new Promise<void>(resolve => {unblock = resolve;});
  const first = new CommunityLocalConsentSetup(path, identity, async (item, english) => {
    effects.push(item + ':' + english);
    if (item === 'agent.instructions') await block;
    return 'applied';
  }, () => clock);
  const second = new CommunityLocalConsentSetup(path, identity, async () => {throw Error('effect must not replay');}, () => clock);
  async function request(consentId: string, items: Parameters<typeof communityLocalConsentPayload>[0]['items']) {
    const payload = communityLocalConsentPayload({consentId, communityId:body.communityId, profileId:body.profileId,
      deviceId:body.deviceId, planDigest:currentCommunityConsentPlanDigest(auth.body), keyEpoch:1, items, issuedAt:clock});
    return parseCommunityLocalConsentSetup({operation:'apply', authorization:auth.envelope,
      receipt:{payload:communityBase64(payload),signature:await sign(owner!.privateKey, communityLocalConsentSigningBytes(payload))}});
  }
  try {
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const begin = parseCommunityLocalConsentSetup({operation:'begin', authorization:auth.envelope});
    const started = await first.handle(begin);
    if (!('consentId' in started) || !started.consentId) throw Error('missing review');
    const consentId = started.consentId;
    const signed = await request(consentId, ['agent.instructions','agent.instructions.english-translation','agent.mcp.codex']);
    expect(await first.handle(signed)).toEqual({success:true,results:{'agent.instructions':'pending','agent.mcp.codex':'pending'}});
    expect(await second.handle(signed)).toEqual({success:true,results:{'agent.instructions':'unconfirmed','agent.mcp.codex':'unconfirmed'}});
    await expect(first.handle(await request(consentId, ['agent.mcp.agy']))).rejects.toThrow('review differs');
    unblock();
    await Bun.sleep(10);
    expect(await second.handle(signed)).toEqual({success:true,results:{'agent.instructions':'applied','agent.mcp.codex':'applied'}});
    expect(effects).toEqual(['agent.instructions:true','agent.mcp.codex:true']);
    current = await authorization(2);
    await expect(second.handle(signed)).rejects.toThrow('enrollment changed');
    expect(() => parseCommunityLocalConsentSetup({...begin, source:'agent'})).toThrow();
  } finally { unblock(); first.close(); second.close(); rmSync(folder, {recursive:true,force:true}); }
});
