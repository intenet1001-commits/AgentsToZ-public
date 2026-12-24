// The Worker's own request checks accept what the Windows Rust crate signs
// (src-tauri/screen-community/tests/access_interop.rs writes rust-signed.json), and the committed issuer
// replies that Rust verifies are genuine accessSigned output. See docs/design/windows-screen-2026-11-08/DESIGN.md.
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {verify} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {checkAccessProof, readAccessRequest, verifyAccessEnvelope} from '../cloud/screen-community/src/accessProtocol';
import {publicKey} from '../cloud/screen-community/src/protocol';

const dir = join(import.meta.dir, '../src-tauri/screen-community/tests/fixtures');
const rust = JSON.parse(readFileSync(join(dir, 'rust-signed.json'), 'utf8'));
const issued = JSON.parse(readFileSync(join(dir, 'access-v2-fixture.json'), 'utf8'));

test('the Worker reads and verifies Rust-signed authorization, directory and relay-ticket requests', () => {
  const expected = {
    authorization: ['authorization', [issued.ids.community]],
    directory: ['directory', [issued.ids.community, null]],
    relayTicket: ['relay-ticket', [issued.ids.community, 'screen', issued.ids.connection, 'client', null]],
  } as const;
  for (const [name, [op, args]] of Object.entries(expected)) {
    const request = readAccessRequest(rust[name], rust.now);
    expect(request.op).toBe(op);
    expect(request.actor).toBe(issued.ids.winEnrollment);
    expect(request.args).toEqual([...args]);
    expect(() => checkAccessProof(request, rust.operationKey)).not.toThrow();
    expect(() => checkAccessProof(request, issued.keys.windows.host)).toThrow('INVALID_PROOF');
  }
  expect(() => readAccessRequest(rust.authorization, rust.now + 60_001)).toThrow();
});

test('the relay hub accepts the Rust bind proof over its exact proof bytes', () => {
  const {ticketId, connectionId, challenge, message} = rust.bind;
  expect(Object.keys(message).sort()).toEqual(['signature', 'type']);
  expect(message.type).toBe('proof');
  // The same expression as relayHub.ts `proofBytes`.
  const bytes = Buffer.from(JSON.stringify(['agentstoz.relay.bind/v2', ticketId, connectionId, challenge]));
  const key = publicKey(rust.operationKey).export({format: 'pem', type: 'spki'});
  expect(verify('sha256', bytes, {key, dsaEncoding: 'ieee-p1363'}, Buffer.from(message.signature, 'base64url'))).toBe(true);
  expect(verify('sha256', Buffer.concat([bytes, Buffer.from('x')]), {key, dsaEncoding: 'ieee-p1363'}, Buffer.from(message.signature, 'base64url'))).toBe(false);
});

test('the committed issuer replies are genuine Worker signatures', () => {
  for (const name of ['authorization', 'macAuthorization', 'directory', 'ticket', 'error']) {
    expect(verifyAccessEnvelope(issued[name], issued.keys.issuer)[0]).toBe(2);
  }
});
