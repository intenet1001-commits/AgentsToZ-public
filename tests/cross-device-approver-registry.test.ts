import {afterEach, describe, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CROSS_DEVICE_APPROVER_MAX, CROSS_DEVICE_APPROVER_PATHS, CROSS_DEVICE_APPROVER_PROOF_WINDOW_MS, CrossDeviceApproverProofVerifier, CrossDeviceApproverRegistry,
  crossDeviceApproverCode, crossDeviceApproverProof, parseCrossDeviceApproverAddArgs, type CrossDeviceApproverCandidate,
} from '../src/crossDeviceApproverRegistry';
import {CROSS_DEVICE_APPROVER_REVIEW_PATH} from '../src/qrRemoteControlClient';
import {createCommunityMobileAgent} from '../src/communityMobileAgent';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'atz-xdev-approvers-')); roots.push(d); return d; };
async function phone(n: number, name = `휴대폰 ${n}`): Promise<CrossDeviceApproverCandidate & {fingerprint: string}> {
  const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {deviceId: id(100 + n), enrollmentId: id(200 + n), biometricPublicKey: raw, name, fingerprint: createHash('sha256').update(raw).digest('hex')};
}
const args = (p: {deviceId: string; enrollmentId: string; fingerprint: string}, expectedRevision: number) =>
  ({deviceId: p.deviceId, enrollmentId: p.enrollmentId, fingerprint: p.fingerprint, expectedRevision});
const KEY = Buffer.alloc(32, 7);
function proved(argsJson: string, issuedAt: number, nonce = '0123456789abcdef0123456789abcdef', key = KEY) {
  return {argsJson, issuedAt, nonce, proof: crossDeviceApproverProof(key, issuedAt, nonce, argsJson)};
}

describe('결재할 휴대폰 registry (2026-12-11)', () => {
  test('starts empty; an added phone is an approver with its issuer-signed key and a fresh grant revision', async () => {
    const registry = new CrossDeviceApproverRegistry(dir(), () => 1000);
    expect(registry.approvers()).toEqual([]);
    expect(registry.hasApprovers()).toBe(false);
    const a = await phone(1), b = await phone(2);
    const review = registry.review([a, b]);
    expect(review).toMatchObject({revision: 0, approvers: []});
    expect(review.candidates.map(c => [c.fingerprint, c.code])).toEqual([[a.fingerprint, crossDeviceApproverCode(a.fingerprint)], [b.fingerprint, crossDeviceApproverCode(b.fingerprint)]]);
    expect(registry.add(args(a, 0), [a, b])).toMatchObject({deviceId: a.deviceId, grantRevision: 1, name: '휴대폰 1'});
    expect(registry.hasApprovers()).toBe(true);
    const [only] = registry.approvers();
    expect(only).toMatchObject({fingerprint: a.fingerprint, grantRevision: 1, mobileDeviceId: a.deviceId, mobileEnrollmentId: a.enrollmentId});
    expect(Buffer.from(only!.publicKey).equals(Buffer.from(a.biometricPublicKey))).toBe(true);
    expect(registry.review([a, b]).candidates.map(c => c.fingerprint)).toEqual([b.fingerprint]);
  });

  test('an addition needs the phone in the directory with the same device, enrollment and key, and the revision the owner saw', async () => {
    const registry = new CrossDeviceApproverRegistry(dir());
    const a = await phone(1), forged = await phone(9);
    expect(registry.add(args(a, 0), [])).toBeNull();
    expect(registry.add({...args(a, 0), fingerprint: forged.fingerprint}, [a])).toBeNull();
    expect(registry.add({...args(a, 0), enrollmentId: id(999)}, [a])).toBeNull();
    expect(registry.add(args(a, 5), [a])).toBeNull();
    expect(registry.approvers()).toEqual([]);
    expect(registry.add(args(a, 0), [a])).not.toBeNull();
    // The same key twice is refused; a re-enrolled phone (new key) replaces itself with a newer grant revision.
    expect(registry.add(args(a, 1), [a])).toBeNull();
    const reenrolled = {...(await phone(1)), deviceId: a.deviceId};
    expect(registry.add(args(reenrolled, 1), [reenrolled])).toMatchObject({grantRevision: 2});
    expect(registry.approvers().map(x => x.fingerprint)).toEqual([reenrolled.fingerprint]);
  });

  test('removing needs the current revision; grant revisions never go back', async () => {
    const registry = new CrossDeviceApproverRegistry(dir());
    const a = await phone(1);
    registry.add(args(a, 0), [a]);
    expect(registry.remove(a.fingerprint, 0)).toBe(false);
    expect(registry.remove(a.fingerprint, 1)).toBe(true);
    expect(registry.hasApprovers()).toBe(false);
    expect(registry.add(args(a, 2), [a])).toMatchObject({grantRevision: 2});
  });

  test('at most eight phones', async () => {
    const registry = new CrossDeviceApproverRegistry(dir());
    for (let i = 0; i < CROSS_DEVICE_APPROVER_MAX; i++) { const p = await phone(i); expect(registry.add(args(p, i), [p])).not.toBeNull(); }
    const extra = await phone(50);
    expect(registry.add(args(extra, CROSS_DEVICE_APPROVER_MAX), [extra])).toBeNull();
  });

  test('a file it cannot read is never 「nobody registered」: approvers() throws and the gate holds', async () => {
    const d = dir(), registry = new CrossDeviceApproverRegistry(d);
    writeFileSync(join(d, 'cross-device-approvers.v1.json'), '{"version":1,"revision":0,"nextGrant":1,"approvers":[{"deviceId":"x"}]}', {mode: 0o600});
    chmodSync(join(d, 'cross-device-approvers.v1.json'), 0o600);
    expect(() => registry.approvers()).toThrow();
    expect(registry.hasApprovers()).toBe(true);
    const a = await phone(1);
    expect(() => registry.add(args(a, 0), [a])).toThrow();
  });
});

describe('the Touch ID owner proof (cross-device-approver-v1)', () => {
  const vectorArgs = JSON.stringify({deviceId: '6f1c2b8e-3a4d-4e5f-9a6b-7c8d9e0f1a2b', enrollmentId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', fingerprint: 'ab'.repeat(32), expectedRevision: 3});
  test('matches the vector the app command signs (src-tauri/src/cross_device_approver.rs)', () => {
    expect(crossDeviceApproverProof(KEY, 1_700_000_000_000, '00ff00ff00ff00ff00ff00ff00ff00ff', vectorArgs))
      .toBe(readFileSync(join(import.meta.dir, 'fixtures/cross-device-approver-proof.txt'), 'utf8').trim());
    expect(crossDeviceApproverCode('ab'.repeat(32))).toBe('ABAB-ABAB');
  });
  test('verifies once, within a minute, with the app key only', () => {
    let now = 1_700_000_000_000;
    const verifier = new CrossDeviceApproverProofVerifier(KEY, () => now);
    const body = proved(vectorArgs, now);
    expect(verifier.verify(body)).toEqual(JSON.parse(vectorArgs));
    expect(() => verifier.verify(body)).toThrow();
    expect(() => verifier.verify(proved(vectorArgs, now, 'ffffffffffffffffffffffffffffffff', Buffer.alloc(32, 8)))).toThrow();
    expect(() => verifier.verify({...proved(vectorArgs, now, '11111111111111111111111111111111'), argsJson: vectorArgs.replace('"expectedRevision":3', '"expectedRevision":4')})).toThrow();
    now += CROSS_DEVICE_APPROVER_PROOF_WINDOW_MS + 1;
    expect(() => verifier.verify(proved(vectorArgs, 1_700_000_000_000, '22222222222222222222222222222222'))).toThrow('오래');
    // A sidecar without the app's owner key (a source or worktree server) can never add.
    expect(() => new CrossDeviceApproverProofVerifier(null).verify(proved(vectorArgs, now))).toThrow();
  });
  test('the arguments are exactly the four keys in the signed order', () => {
    expect(() => parseCrossDeviceApproverAddArgs(JSON.stringify({...JSON.parse(vectorArgs), publicKey: 'x'}))).toThrow();
    const reordered = JSON.parse(vectorArgs);
    expect(parseCrossDeviceApproverAddArgs(vectorArgs)).toEqual(reordered);
    expect(() => parseCrossDeviceApproverAddArgs(JSON.stringify({expectedRevision: 3, ...reordered}))).toThrow();
    expect(() => parseCrossDeviceApproverAddArgs(JSON.stringify({fingerprint: reordered.fingerprint, deviceId: reordered.deviceId, enrollmentId: reordered.enrollmentId, expectedRevision: 3}))).toThrow();
    expect(() => parseCrossDeviceApproverAddArgs(vectorArgs.replace('ab', 'AB'))).toThrow();
  });
});

describe('no remote path registers an approver', () => {
  const api = readFileSync(join(import.meta.dir, '../api-server.ts'), 'utf8');
  test('the add route is a management route that requires the owner proof before it adds', () => {
    expect(CROSS_DEVICE_APPROVER_REVIEW_PATH).toBe(CROSS_DEVICE_APPROVER_PATHS.review);
    const handler = api.slice(api.indexOf('async function crossDeviceApproverManagement'), api.indexOf('async function handleRemoteControlManagementRequest('));
    expect(handler).toContain("requireRemoteControlBodyKeys(body,['argsJson','issuedAt','nonce','proof'])");
    expect(handler.indexOf('crossDeviceApproverProofs.verify(body)')).toBeGreaterThan(0);
    expect(handler.indexOf('crossDeviceApproverProofs.verify(body)')).toBeLessThan(handler.indexOf('crossDeviceApprovers.add('));
    // The only place anything is added in the sidecar.
    expect(api.split('crossDeviceApprovers.add(').length).toBe(2);
    // The proof key is the app process's owner key, absent in a source server.
    expect(api).toContain('new CrossDeviceApproverProofVerifier(appOwnerKey)');
    expect(api).toMatch(/const appOwnerKey = IS_BUNDLED_API_SIDECAR \? seatOwnerKey\(SIDECAR_INHERITED_SECRETS, process\.env\) : null;/);
  });
  test('the MCP server, the phone channel and the app command list offer no way to add', () => {
    const mcp = readFileSync(join(import.meta.dir, '../agentstoz-use-mcp-server.ts'), 'utf8');
    expect(mcp).not.toContain('cross-device-approvers');
    expect(mcp).not.toContain('crossDeviceApprover');
    const agent = createCommunityMobileAgent({host: {} as never, target: async () => null,
      approvals: {inbox: async () => ({registered: false, approvals: []}), decide: async () => { throw Error(); }, stop: async () => { throw Error(); }, receipt: async () => null}});
    const ops = JSON.stringify(agent);
    expect(ops).not.toMatch(/regist|enrol|approver/i);
    const lib = readFileSync(join(import.meta.dir, '../src-tauri/src/lib.rs'), 'utf8');
    expect(lib).toContain('cross_device_approver::cross_device_approver_add');
    const command = readFileSync(join(import.meta.dir, '../src-tauri/src/cross_device_approver.rs'), 'utf8');
    // The command asks macOS for Touch ID before it signs anything.
    expect(command.indexOf('mac::authenticate(&reason(&args))?')).toBeLessThan(command.indexOf('proof(owner_key()'));
  });
});
