/**
 * journey ④'s same-Mac guarantee, as one golden value (M3-DESIGN §5.4). A tap names its Mac by the lowercase hex SHA-256 of
 * the Mac identity key's X9.63 point — the relay derives it from the signed Workroom notice (`hex(sha256(macKey))`,
 * supabase/functions/screen-push/protocol.ts) and the phone from the same field (`WorkroomActivityEvent.macFingerprint`);
 * `push.identity` answers AgentsToZ Screen's `--workroom-viewer-fingerprint` (`ScreenControlIdentity.fingerprint`, printed as
 * `%02x` per byte). The fixture is the shared push contract key (native/screen-control/Tests/PushContract/vectors.json
 * `macPublic`, the key that signed `workroomActivity`); the Swift side pins the same expected hex. If either side changed
 * its derivation or encoding, every tap would quietly become NO_MAC — this fails first.
 */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {decodeWorkroomActivity, hex, sha256} from '../supabase/functions/screen-push/protocol';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {isScreenViewerFingerprint} from '../src/mobileExternalSessions';
import {createWorkroomPushIdentity} from '../src/workroomPushIdentity';
import {WORKROOM_PUSH_IDENTITY_ACTION, isWorkroomPushMac, normalizeWorkroomPushEnvelope, pickWorkroomPushHost} from '../src/workroomPushTap';

const vectors = JSON.parse(readFileSync(new URL('../native/screen-control/Tests/PushContract/vectors.json', import.meta.url), 'utf8'));
/** sha256(04 ‖ X ‖ Y) of vectors.json `macPublic`, lowercase hex. The Swift checks pin this same string. */
const WORKROOM_PUSH_GOLDEN_MAC = '4212ea3ed902d484bdf9ed7927072874b2497ee6aa648179cbc4e1b5c3e187be';
const bytes = (h: string) => Uint8Array.from(h.match(/../g)!, b => parseInt(b, 16));

test('the fixture is the X9.63 point that signed the workroom vector, and its fingerprint is the golden hex', async () => {
  expect(vectors.macPublic).toMatch(/^04[0-9a-f]{128}$/);
  expect(createHash('sha256').update(bytes(vectors.macPublic)).digest('hex')).toBe(WORKROOM_PUSH_GOLDEN_MAC);
  // The relay's own derivation from the signed notice (what it addresses the push by), on the contract vector.
  const event = decodeWorkroomActivity(bytes(vectors.workroomActivity.message));
  expect(hex(event.macKey)).toBe(vectors.macPublic);
  expect(hex(await sha256(event.macKey))).toBe(WORKROOM_PUSH_GOLDEN_MAC);
});

test('push.identity carries the golden hex unchanged, Mac to page, and the page matches a tap naming it', async () => {
  // The Mac's reader keeps the exact string the Screen binary printed (already trimmed by its runner).
  const reader = createWorkroomPushIdentity(async () => WORKROOM_PUSH_GOLDEN_MAC, () => 0);
  const read = await reader.read();
  expect(read).toBe(WORKROOM_PUSH_GOLDEN_MAC);
  expect(isScreenViewerFingerprint(read)).toBe(true);
  const gateway = createMobileWorkspaceGateway({
    terminal: async () => ({sessions: []}), active: () => true,
    resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
    consent: async () => ({targetIds: new Set(['runtime_1234']), workspaceScopes: [], isActive: () => true, requestOwner: 'device_1234'}),
    perform: async () => { throw new Error('perform must not run'); },
    pushIdentity: () => reader.read(),
  });
  const answer = await gateway({operation: 'workspace', targetId: 'control_1234', requestId: 'request_push_1', workspace: {action: WORKROOM_PUSH_IDENTITY_ACTION}}, [], 'owner');
  // …and the phone's normalizer reads it back as the same string.
  const page = normalizeMobileWorkspaceResult(JSON.parse(JSON.stringify(answer)));
  expect(page).toEqual({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: WORKROOM_PUSH_GOLDEN_MAC});
  expect(isWorkroomPushMac(page.screenFingerprint)).toBe(true);
  // The app hands the tap over with `mac` = the phone's hex of the same digest.
  const envelope = normalizeWorkroomPushEnvelope({id: 'f'.repeat(32), tap: {mac: WORKROOM_PUSH_GOLDEN_MAC, session: '0'.repeat(32), turn: '1', kind: 'turn-finished'}});
  expect(envelope?.tap.mac).toBe(WORKROOM_PUSH_GOLDEN_MAC);
  expect(pickWorkroomPushHost(envelope!.tap, [{hostId: 'A', mac: page.screenFingerprint ?? null, settled: true}], null)).toBe('A');
});

test('another encoding of the same digest is refused on every hop, so a drift shows as a failing check, not a silent match', async () => {
  const digest = bytes(WORKROOM_PUSH_GOLDEN_MAC);
  const drifted = [
    WORKROOM_PUSH_GOLDEN_MAC.toUpperCase(), `0x${WORKROOM_PUSH_GOLDEN_MAC}`, `${WORKROOM_PUSH_GOLDEN_MAC}\n`,
    Buffer.from(digest).toString('base64'), Array.from(digest, b => b.toString(16).padStart(2, '0')).join(':'),
    WORKROOM_PUSH_GOLDEN_MAC.slice(0, 32), // a 16-byte cut, like the session hash
  ];
  for (const value of drifted) {
    expect(isScreenViewerFingerprint(value)).toBe(false);
    expect(isWorkroomPushMac(value)).toBe(false);
    expect(await createWorkroomPushIdentity(async () => value, () => 0).read()).toBeNull();
    expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: value})).toThrow('Mac 알림 확인 응답 형식 오류');
    expect(normalizeWorkroomPushEnvelope({id: 'f'.repeat(32), tap: {mac: value, session: '0'.repeat(32), turn: '1', kind: 'turn-finished'}})).toBeNull();
  }
});
